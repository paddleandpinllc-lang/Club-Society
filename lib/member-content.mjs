export const CONTENT_NOTICE = "This content conflicts with the Community Guidelines. Remove abusive, explicit, threatening, or scam language and try again.";

const textFields = new Set([
  "firstName", "lastName", "username", "bio", "dateBio", "dateIdea", "title", "description", "note",
  "name", "location", "course", "venue", "body", "eventName", "participants", "playerA", "playerB",
  "winner", "contactName", "experience", "levels", "price", "cost", "city", "skill",
  "website",
]);

const prohibited = [
  /\b(?:fuck(?:ing|er|ers)?|motherfucker|cunt|nigg(?:er|a)s?|faggots?|trann(?:y|ies)|kikes?|retards?)\b/u,
  /\b(?:kill|stab|rape)\s+(?:you|them|him|her|yourself)\b/u,
  /\bshoot\s+(?:you|them|him|her|yourself)\b(?!\s+(?:a (?:text|message|note)|an email)\b)/u,
  /\b(?:send|sell|buy|share|trade|want|request)\s+(?:(?:me|my|your|us|some|the)\s+)*(?:nudes?|explicit photos?|child porn|sexual services)\b/u,
  /\b(?:pornhub|xvideos|xnxx|child porn|csam|revenge porn|rape threats?)\b/u,
  /\b(?:send|give|share|text)\s+(?:(?:me|us|your|the)\s+)*(?:verification code|one time password|bank login|credit card number)\b/u,
];

function checkText(value) {
  const normalized = value.normalize("NFKD").toLowerCase()
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ");
  return prohibited.some((pattern) => pattern.test(normalized));
}

export function hasObjectionableContent(value, field = "", depth = 0) {
  if (depth > 24) return true;
  if (typeof value === "string") return textFields.has(field) && checkText(value);
  if (Array.isArray(value)) return value.some((item) => hasObjectionableContent(item, field, depth + 1));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) => hasObjectionableContent(item, key, depth + 1));
}
