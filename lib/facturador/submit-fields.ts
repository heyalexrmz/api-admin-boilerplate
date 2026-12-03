import { ApiError } from "../api-contracts";

const GENERIC_RFCS = new Set(["XAXX010101000", "XEXX010101000"]);
// The RFC skips these words, so its initials can still confirm the split.
const RFC_SKIPPED_CONNECTORS = new Set(["DE", "DEL", "LA", "LAS", "LOS"]);
const UNSUPPORTED_PARTICLES = new Set([
  "DA", "DAS", "DEN", "DER", "DI", "DO", "DOS", "DU",
  "LE", "MAC", "MC", "SAN", "SANTA", "SANTO", "VAN", "VON", "Y",
]);

function isPersonaFisicaRfc(rfc: string): boolean {
  return /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(rfc) && !GENERIC_RFCS.has(rfc);
}

function nameKey(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
}

// Logs which name structure was rejected without storing the name: the RFC's
// name letters, and each word as its initial unless it is a connector,
// particle or SAT-skipped given name. "LOPEZ TORRES, ANA" → "rfc=LOTA words=L… T…, A…".
function nameShape(taxpayer: string, rfc: string): string {
  const words = taxpayer.split(/\s+/).slice(0, 12).map((part) => {
    const key = nameKey(part);
    if (RFC_SKIPPED_CONNECTORS.has(key) || UNSUPPORTED_PARTICLES.has(key) || RFC_SKIPPED_GIVEN_NAMES.has(key)) {
      return key;
    }
    return `${key[0]}…${key.replace(/\p{L}/gu, "")}`;
  });
  return `rfc=${rfc.slice(0, 4)} words=${words.join(" ")}`;
}

function ambiguousTaxpayerName(logReason: string, taxpayer: string, rfc: string): ApiError {
  return new ApiError({
    status: 400,
    code: "ambiguous_taxpayer_name",
    type: "validation_error",
    message: "No podemos separar el nombre completo con suficiente certeza. Envía taxpayer_name, taxpayer_last_name y taxpayer_second_last_name por separado.",
    param: "taxpayer",
    logReason,
    logDetail: nameShape(taxpayer, rfc),
  });
}

function splitTaxpayerName(taxpayer: string, rfc: string): Record<string, string> {
  const parts = taxpayer.split(/\s+/);
  const keys = parts.map(nameKey);
  if (parts.some((part) => !/^[\p{L}\p{M}]+(?:[-'’][\p{L}\p{M}]+)*$/u.test(part))) {
    throw ambiguousTaxpayerName("unsupported_characters", taxpayer, rfc);
  }
  if (keys.some((key) => UNSUPPORTED_PARTICLES.has(key))) {
    throw ambiguousTaxpayerName("unsupported_particle", taxpayer, rfc);
  }

  // Surnames are two words outside a connector, and each keeps the connectors
  // before it: "ANA DE LA CRUZ PEREZ" has "DE LA CRUZ" as a surname.
  const significant = keys.flatMap((key, index) => (RFC_SKIPPED_CONNECTORS.has(key) ? [] : [index]));
  if (significant.length < 3) throw ambiguousTaxpayerName("too_few_words", taxpayer, rfc);
  if (RFC_SKIPPED_CONNECTORS.has(keys.at(-1)!)) throw ambiguousTaxpayerName("misplaced_connector", taxpayer, rfc);

  // Names arrive given-names-first ("ANA LOPEZ PEREZ") or surnames-first
  // ("LOPEZ PEREZ ANA"). RFC initials pick the order; when both orders fit the
  // RFC, the name stays ambiguous. This is not SAT identity validation.
  const candidates: Split[] = [];
  if (!RFC_SKIPPED_CONNECTORS.has(keys[0]!)) {
    const lastGiven = significant.at(-3)!;
    const lastName = significant.at(-2)!;
    candidates.push({
      given: [0, lastGiven + 1], last: [lastGiven + 1, lastName + 1], second: [lastName + 1, parts.length],
    });
  }
  candidates.push({
    last: [0, significant[0]! + 1], second: [significant[0]! + 1, significant[1]! + 1],
    given: [significant[1]! + 1, parts.length],
  });

  const matches = candidates.filter((split) => rfcConfirms(split, keys, rfc));
  if (matches.length === 0) throw ambiguousTaxpayerName("initials_mismatch", taxpayer, rfc);
  if (matches.length > 1) throw ambiguousTaxpayerName("ambiguous_name_order", taxpayer, rfc);
  const [split] = matches;
  return {
    taxpayer_name: parts.slice(...split!.given).join(" "),
    taxpayer_last_name: parts.slice(...split!.last).join(" "),
    taxpayer_second_last_name: parts.slice(...split!.second).join(" "),
  };
}

type Split = Record<"given" | "last" | "second", [number, number]>;

// SAT skips these as a first given name when another follows (Anexo 9).
const RFC_SKIPPED_GIVEN_NAMES = new Set(["MARIA", "MA", "M", "JOSE", "J"]);
// SAT replaces the last letter with X when the four letters spell one of these.
const RFC_INCONVENIENT_WORDS = new Set([
  "BUEI", "BUEY", "CACA", "CACO", "CAGA", "CAGO", "CAKA", "CAKO", "COGE", "COJA",
  "COJE", "COJI", "COJO", "CULO", "FETO", "GUEY", "JOTO", "KACA", "KACO", "KAGA",
  "KAGO", "KOGE", "KOJO", "KAKA", "KULO", "MAME", "MAMO", "MEAR", "MEAS", "MEON",
  "MION", "MOCO", "MULA", "PEDA", "PEDO", "PENE", "PUTA", "PUTO", "QULO", "RATA", "RUIN",
]);

function significantKeys(keys: string[], [start, end]: [number, number]): string[] {
  return keys.slice(start, end).filter((key) => !RFC_SKIPPED_CONNECTORS.has(key));
}

function rfcConfirms(split: Split, keys: string[], rfc: string): boolean {
  const given = significantKeys(keys, split.given);
  const [last] = significantKeys(keys, split.last);
  const [second] = significantKeys(keys, split.second);
  if (!given[0] || !last || !second) return false;
  if (last[0] !== rfc[0] || second[0] !== rfc[2]) return false;

  // Accept the first given name's initial too: senders don't always know the
  // SAT skip rule was applied, and the surnames already have to match.
  const givenInitials = [given[0][0]];
  if (RFC_SKIPPED_GIVEN_NAMES.has(given[0]) && given[1]) givenInitials.push(given[1][0]);
  return givenInitials.some(
    (initial) => initial === rfc[3] || (rfc[3] === "X" && RFC_INCONVENIENT_WORDS.has(rfc.slice(0, 3) + initial)),
  );
}

function trimmedField(fields: Record<string, string>, name: string): string | null {
  const value = fields[name]?.trim();
  return value ? value : null;
}

export function normalizeTicketSubmitFields(
  fields: Record<string, string>
): Record<string, string> {
  const normalized = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, value.trim()])
  );
  const taxpayer = trimmedField(normalized, "taxpayer");
  const taxpayerName = trimmedField(normalized, "taxpayer_name");
  const taxpayerLastName = trimmedField(normalized, "taxpayer_last_name");
  const taxpayerSecondLastName = trimmedField(normalized, "taxpayer_second_last_name");

  const rfc = (normalized.tax_id ?? "").toUpperCase();
  if (taxpayer && !isPersonaFisicaRfc(rfc)) return normalized;
  if (taxpayer && !taxpayerName && !taxpayerLastName && !taxpayerSecondLastName) {
    return { ...normalized, ...splitTaxpayerName(taxpayer, rfc) };
  }

  if (!taxpayerName) {
    throw new ApiError({
      status: 400,
      code: "missing_field",
      type: "validation_error",
      message: "taxpayer is required for persona moral, or taxpayer_name is required for persona fisica.",
      param: "taxpayer",
    });
  }

  if (!taxpayerLastName) {
    throw new ApiError({
      status: 400,
      code: "missing_field",
      type: "validation_error",
      message: "taxpayer_last_name is required for persona fisica.",
      param: "taxpayer_last_name",
    });
  }

  if (!taxpayerSecondLastName) {
    throw new ApiError({
      status: 400,
      code: "missing_field",
      type: "validation_error",
      message: "taxpayer_second_last_name is required for persona fisica.",
      param: "taxpayer_second_last_name",
    });
  }

  return normalized;
}
