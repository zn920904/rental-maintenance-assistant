// The rooms a report can name. The prompt, the API and the database use the same list.

export const ROOMS = [
  "kitchen",
  "bathroom",
  "bedroom",
  "living_room",
  "laundry",
  "hallway",
  "basement",
  "garage",
  "outside",
] as const;
export type Room = (typeof ROOMS)[number];

// How tenants, and models, write the rooms in English, Chinese and Spanish
const WRITTEN: Record<Room, RegExp> = {
  kitchen: /\bkitchen|厨房|\bcocina/i,
  bathroom: /\bbath(room)?s?\b|\b(rest|wash)room|\btoilet room|浴室|卫生间|洗手间|厕所|\bbaño/i,
  bedroom: /\bbed ?room|卧室|\bdormitorio|\brecámara|\bhabitación/i,
  living_room: /\bliving[ _-]?room|\blounge\b|客厅|\bsala\b/i,
  laundry: /\blaundry|洗衣房|\blavander[ií]a|\blavadero/i,
  hallway: /\bhall(way)?\b|\bcorridor|走廊|\bpasillo/i,
  basement: /\bbasement|\bcellar|地下室|\bsótano/i,
  garage: /\bgarage|车库|\bgaraje|\bcochera/i,
  outside: /\boutside|\bbalcony|\bpatio|\b(back|front)?yard\b|\bporch|阳台|院子|\bbalcón/i,
};

export const roomsIn = (text: string): Room[] => ROOMS.filter((room) => WRITTEN[room].test(text));

// The room without any model: only if the tenant names exactly one.
export function roomFromWords(text: string): Room | null {
  const found = roomsIn(text);
  return found.length === 1 ? found[0] : null;
}

export type RoomMatch = "exact" | "snapped" | "none" | "unknown" | "ambiguous" | "contradiction";

// Turns the room a model wrote into one from the list, or into null. No room is better than a
// wrong one: it sends a repair person to the wrong place and hides a second problem.
export function groundRoom(
  written: string | null,
  tenantWords: string,
): { room: Room | null; match: RoomMatch } {
  const text = written?.trim() ?? "";
  if (!text) return { room: null, match: "none" };
  const found = roomsIn(text);
  if (found.length === 0) return { room: null, match: "unknown" };
  if (found.length > 1) return { room: null, match: "ambiguous" };
  const [room] = found;
  const mentioned = roomsIn(tenantWords);
  if (mentioned.length > 0 && !mentioned.includes(room)) return { room: null, match: "contradiction" };
  return { room, match: text === room ? "exact" : "snapped" };
}
