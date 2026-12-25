// Removes contact details and access codes from a tenant's text before a vendor or a model
// that writes for a vendor sees it. Names and addresses are not recognized.
const PRIVATE: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email removed]"],
  [/\b(code|pin|passcode|combination|código)\b(\s+(is|es|to\s+\w+\s+is))?[\s:#=]*\d[\d-]{2,9}/gi, "[code removed]"],
  [/(密码|门禁码)[是为:：\s]*\d{3,10}/g, "[code removed]"],
  // International, then US with and without area code, then Chinese mobile numbers
  [/\+\d[\d\s().-]{6,}\d/g, "[phone removed]"],
  [/(?<!\d)(1[\s.-]?)?(\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g, "[phone removed]"],
  [/(?<![\d-])\d{3}[\s.-]\d{4}(?![\d-])/g, "[phone removed]"],
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[phone removed]"],
];

export const redactPrivate = (text: string) =>
  PRIVATE.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
