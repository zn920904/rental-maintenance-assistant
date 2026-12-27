// Compares what a model read from a label with the appliances that are registered for the home.

export type Appliance = { id: string; name: string; brand: string; model: string; serial: string };
export type ApplianceMatch = "serial" | "similar_serial" | "model" | "unknown" | "none";

const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
// Characters that people and models confuse on a worn label. This is safe only because the result
// is a registered appliance: nothing is ever corrected into a value that does not exist.
const lookAlike = (code: string) => plain(code).replace(/O/g, "0").replace(/[IL]/g, "1");

export function findAppliance(
  read: { serial: string | null; model: string | null },
  registered: Appliance[],
): { appliance: Appliance | null; match: ApplianceMatch } {
  const only = (same: (a: Appliance) => boolean) => {
    const found = registered.filter(same);
    return found.length === 1 ? found[0] : null;
  };
  const { serial, model } = read;
  if (serial && plain(serial)) {
    const exact = only((a) => plain(a.serial) === plain(serial));
    if (exact) return { appliance: exact, match: "serial" };
    const similar = only((a) => lookAlike(a.serial) === lookAlike(serial));
    if (similar) return { appliance: similar, match: "similar_serial" };
    // The model is no second chance: the same model with another serial is another appliance.
    return { appliance: null, match: "unknown" };
  }
  if (model && plain(model)) {
    const same = only((a) => plain(a.model) === plain(model));
    return same ? { appliance: same, match: "model" } : { appliance: null, match: "unknown" };
  }
  return { appliance: null, match: "none" };
}
