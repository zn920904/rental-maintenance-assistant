import { expect, test } from "vitest";
import { redactPrivate } from "@/domain/redact";

test.each([
  ["call 205-555-0100 please", "call [phone removed] please"],
  ["call (205) 555-0100", "call [phone removed]"],
  ["call 2055550100", "call [phone removed]"],
  ["call 555-0100", "call [phone removed]"],
  ["call +1 205 555 0100", "call [phone removed]"],
  ["电话13812345678", "电话[phone removed]"],
  ["mail jo.b+home@mail.example.com now", "mail [email removed] now"],
  ["The door code is 4412", "The door [code removed]"],
  ["gate code: 44-12", "gate [code removed]"],
  ["门禁码是8812", "[code removed]"],
])("%s", (text, expected) => {
  expect(redactPrivate(text)).toBe(expected);
});

test.each([
  "It has dripped since 2026-12-25, about 3 times an hour",
  "The dishwasher shows error code E24",
  "Model WF45K6200, water is at 140 degrees",
  "Unit 7, built in 1998",
])("keeps what a repair person needs: %s", (text) => {
  expect(redactPrivate(text)).toBe(text);
});
