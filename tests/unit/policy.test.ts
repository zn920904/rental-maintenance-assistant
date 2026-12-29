import { expect, test } from "vitest";
import { decide, type Action, type Tie } from "@/auth/policy";

const ACTIONS: Action[] = [
  "ticket:read", "ticket:photos", "ticket:brief", "ticket:close", "ticket:dispatch", "visit:read", "visit:book",
  "conversation:read", "conversation:write", "conversation:share",
];

// The whole policy. A change of who may do what has to be made here too.
test.each<[Tie | null, string]>([
  //             read photos brief close search visit book | read write share
  ["household", " +    -      -     -     -      +     +      -    -     -  "],
  ["manager", "   +    +      +     +     +      +     +      -    -     -  "],
  ["vendor", "    -    +      +     -     -      -     -      -    -     -  "],
  ["author", "    -    -      -     -     -      -     -      +    +     +  "],
  ["reader", "    -    -      -     -     -      -     -      +    -     -  "],
  [null, "        .    .      .     .     .      .     .      .    .     .  "],
])("%s", (tie, row) => {
  const signs = { allow: "+", forbidden: "-", hidden: "." };
  expect(ACTIONS.map((action) => signs[decide(tie, action)])).toEqual(row.trim().split(/\s+/));
});

test("an action that nobody wrote down is not allowed", () => {
  expect(decide("manager", "ticket:delete" as Action)).toBe("forbidden");
  expect(decide(null, "ticket:delete" as Action)).toBe("hidden");
});
