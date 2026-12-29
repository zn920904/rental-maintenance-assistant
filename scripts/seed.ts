import { loadEnvConfig } from "@next/env";

// Load the .env files before any module reads process.env.
loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

// Fixed ids, so the examples in the README work after every seed.
const HOMES = [
  {
    property: { id: "11111111-1111-4111-8111-111111111111", name: "Bayview Flats", jurisdiction: "US-CA", timeZone: "America/Los_Angeles", email: "office@bayview.example" },
    unit: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", label: "2B" },
    appliance: { name: "Refrigerator", brand: "Northfield", model: "NF-R210", serial: "NF23-04416" },
  },
  {
    property: { id: "22222222-2222-4222-8222-222222222222", name: "Magnolia Court", jurisdiction: "US-AL", timeZone: "America/Chicago", email: "office@magnolia.example" },
    unit: { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", label: "7" },
    appliance: { name: "Dishwasher", brand: "Brightwell", model: "BW-D300", serial: "BW24-01783" },
  },
] as const;

// Two plumbers in Alabama, so the same time can be booked twice there.
const VENDORS = [
  { id: "c1111111-1111-4111-8111-111111111111", name: "Golden Gate Repairs", email: "jobs@golden-gate.example", jurisdiction: "US-CA", trades: ["gas", "plumbing", "heating", "lock", "electrical", "appliance", "other"] },
  { id: "c2222222-2222-4222-8222-222222222222", name: "Magic City Plumbing", email: "jobs@magic-city.example", jurisdiction: "US-AL", trades: ["gas", "plumbing"] },
  { id: "c3333333-3333-4333-8333-333333333333", name: "Vulcan Home Services", email: "jobs@vulcan.example", jurisdiction: "US-AL", trades: ["plumbing", "heating", "lock", "electrical", "appliance"] },
] as const;

// The invented people of src/dev-idp/users.ts
const [CALIFORNIA, ALABAMA] = HOMES;
const MEMBERSHIPS = [
  { userId: "tenants:ada", unitId: ALABAMA.unit.id },
  { userId: "tenants:cleo", unitId: ALABAMA.unit.id },
  { userId: "tenants:bo", unitId: CALIFORNIA.unit.id },
  { userId: "staff:maya", propertyId: ALABAMA.property.id },
  { userId: "staff:omar", propertyId: CALIFORNIA.property.id },
  { userId: "staff:vic", vendorId: VENDORS[1].id },
];

// Real accounts have ids that nobody can choose. "tenants:ada=tenants:4f1c…,staff:maya=staff:9b2e…"
// says who plays whom, and then only they get a home, a property or a company.
const PEOPLE = process.env.SEED_PEOPLE && new Map(process.env.SEED_PEOPLE.split(",").map((pair) => pair.split("=") as [string, string]));

async function main() {
  const { db } = await import("@/db/client");
  const { appliances, memberships, properties, units, vendors } = await import("@/db/schema");
  for (const { property, unit, appliance } of HOMES) {
    await db().insert(properties).values(property).onConflictDoUpdate({ target: properties.id, set: { email: property.email } });
    await db().insert(units).values({ ...unit, propertyId: property.id }).onConflictDoNothing();
    await db().insert(appliances).values({ ...appliance, unitId: unit.id }).onConflictDoNothing();
    console.log(`${property.jurisdiction}  unit ${unit.id}  ${property.name} ${unit.label}`);
  }
  for (const { trades, ...vendor } of VENDORS) {
    await db().insert(vendors).values({ ...vendor, trades: [...trades] }).onConflictDoUpdate({ target: vendors.id, set: { email: vendor.email } });
  }
  console.log(`${VENDORS.length} vendors`);
  const members = PEOPLE
    ? MEMBERSHIPS.flatMap((membership) => {
        const userId = PEOPLE.get(membership.userId);
        return userId ? [{ ...membership, userId }] : [];
      })
    : MEMBERSHIPS;
  if (members.length > 0) await db().insert(memberships).values(members).onConflictDoNothing();
  console.log(`${members.length} memberships`);
  await db().$client.end(); // otherwise the script waits for the idle timeout
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
