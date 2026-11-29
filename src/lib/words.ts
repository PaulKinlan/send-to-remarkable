/**
 * Generates memorable, unguessable delivery addresses such as
 * `amber-falcon-river-maple-quartz@in.sendvia.me` using crypto randomness.
 */

// 256 short, unambiguous English words -> 8 bits of entropy per word.
export const WORDS = [
  "able", "acid", "acorn", "actor", "agent", "alarm", "album", "alpha", "amber", "anchor",
  "angle", "apple", "april", "arena", "arrow", "atlas", "audio", "autumn", "avenue", "badge",
  "bagel", "baker", "bamboo", "banjo", "barley", "basil", "beach", "beacon", "berry", "bison",
  "blade", "blossom", "bonus", "border", "bottle", "branch", "brave", "breeze", "brick", "bridge",
  "bronze", "brook", "bucket", "butter", "cabin", "cactus", "camel", "canal", "candle", "canyon",
  "carbon", "cargo", "carpet", "castle", "cedar", "cello", "chalk", "cherry", "chess", "cider",
  "circle", "citrus", "clover", "cobalt", "comet", "copper", "coral", "cotton", "crane", "crater",
  "cricket", "crystal", "cumin", "daisy", "delta", "denim", "desert", "diamond", "dolphin", "dragon",
  "dune", "eagle", "earth", "echo", "ember", "emerald", "engine", "falcon", "fennel", "fern",
  "fiddle", "field", "flame", "flute", "forest", "fossil", "fox", "frost", "galaxy", "garden",
  "garnet", "ginger", "glacier", "globe", "granite", "grape", "gravel", "harbor", "harvest", "hazel",
  "heron", "hickory", "honey", "horizon", "iris", "island", "ivory", "jade", "jasmine", "jelly",
  "jungle", "kayak", "kernel", "kettle", "kiwi", "lagoon", "lantern", "lark", "lava", "lemon",
  "lilac", "linen", "lotus", "lunar", "magnet", "mango", "maple", "marble", "meadow", "melon",
  "meteor", "mint", "mirror", "mosaic", "moss", "nectar", "needle", "nickel", "noble", "nova",
  "nutmeg", "oasis", "ocean", "olive", "onyx", "opal", "orbit", "orchid", "otter", "oyster",
  "paddle", "palm", "panda", "paper", "parrot", "pebble", "pepper", "piano", "pilot", "pine",
  "planet", "plum", "polar", "poppy", "prairie", "prism", "pulse", "quartz", "quill", "rabbit",
  "radar", "raven", "reef", "ribbon", "river", "robin", "rocket", "rose", "ruby", "saddle",
  "saffron", "sage", "salmon", "sapphire", "satin", "scarlet", "shadow", "shell", "sierra", "silver",
  "sketch", "slate", "snow", "solar", "sonic", "spark", "spruce", "squid", "stone", "storm",
  "summit", "sunset", "swan", "tango", "thistle", "thunder", "tiger", "timber", "topaz", "tulip",
  "tundra", "turtle", "velvet", "violet", "vista", "walnut", "willow", "winter", "wren", "yarrow",
  "yellow", "zebra", "zenith", "zephyr", "aspen", "bay", "cove", "dawn", "dusk", "elm",
  "fjord", "glen", "grove", "heath", "inlet", "knoll", "loch", "marsh", "mesa", "peak",
  "ridge", "shore", "sound", "vale", "wharf", "wood",
] as const;

export function randomWords(count: number): string[] {
  const bytes = new Uint8Array(count);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => WORDS[b % WORDS.length]!);
}

export function generateEmailIdentifier(domain: string, count = 5): string {
  return `${randomWords(count).join("-")}@${domain.toLowerCase()}`;
}
