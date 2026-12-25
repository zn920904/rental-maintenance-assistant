// The tests empty their database, so refuse any name that does not end with _test.
export function testDatabaseName(url: string | undefined): string {
  const name = url ? new URL(url).pathname.slice(1) : "";
  if (!/^[a-z0-9_]+_test$/.test(name)) throw new Error(`refusing to run tests against "${name}"`);
  return name;
}
