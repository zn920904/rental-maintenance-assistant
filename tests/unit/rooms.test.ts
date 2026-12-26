import { describe, expect, test } from "vitest";
import { groundRoom, ROOMS, roomFromWords, roomsIn } from "@/domain/rooms";

describe("rooms in a tenant's words", () => {
  test.each(ROOMS)("%s is found by its own name", (room) => {
    expect(roomsIn(room)).toEqual([room]);
  });

  test.each([
    ["The sink in the bath is blocked", "bathroom"],
    ["厨房水龙头漏水", "kitchen"],
    ["El baño no tiene luz", "bathroom"],
    ["The living-room window", "living_room"],
    ["bedrooms", "bedroom"],
    ["The light on the balcony", "outside"],
  ])("%s", (text, room) => {
    expect(roomsIn(text)).toEqual([room]);
  });

  test.each(["The tap drips", "A challenge", "The Bathurst building", "salad"])("no room in: %s", (text) => {
    expect(roomsIn(text)).toEqual([]);
  });

  test("a room is taken from the words only if there is exactly one", () => {
    expect(roomFromWords("smoke in the garage")).toBe("garage");
    expect(roomFromWords("smoke in the garage and the kitchen")).toBeNull();
    expect(roomFromWords("smoke")).toBeNull();
  });
});

describe("the room a model wrote", () => {
  test.each([
    ["kitchen", "the tap drips", "kitchen", "exact"],
    ["Kitchen sink", "the tap drips", "kitchen", "snapped"],
    ["living room", "it is cold", "living_room", "snapped"],
    ["厨房", "水龙头漏水", "kitchen", "snapped"],
    ["kitchen", "厨房水龙头漏水", "kitchen", "exact"],
    ["bathroom", "water from the bathroom drips into the kitchen", "bathroom", "exact"],
    [null, "the kitchen tap drips", null, "none"],
    ["  ", "the kitchen tap drips", null, "none"],
    ["conservatory", "it is cold", null, "unknown"],
    ["kitchen or bathroom", "it is wet", null, "ambiguous"],
    ["kitchen", "the bathroom tap drips", null, "contradiction"],
  ])("%s, tenant: %s -> %s (%s)", (written, words, room, match) => {
    expect(groundRoom(written, words)).toEqual({ room, match });
  });
});
