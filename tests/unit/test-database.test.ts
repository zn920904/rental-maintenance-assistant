import { expect, test } from "vitest";
import { testDatabaseName } from "../test-database";

test("accepts only database names that end with _test", () => {
  expect(testDatabaseName("postgres://u:p@localhost/rental_test")).toBe("rental_test");
  for (const url of ["postgres://u:p@localhost/rental", "postgres://u:p@localhost/a?x=_test", undefined]) {
    expect(() => testDatabaseName(url)).toThrow("refusing");
  }
});
