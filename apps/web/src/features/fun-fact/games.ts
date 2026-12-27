import type { components } from "@/lib/api/schema";

export type Game = components["schemas"]["StartRound"]["game"];
export type Mode = NonNullable<components["schemas"]["StartRound"]["mode"]>;
export type Round = components["schemas"]["Round"];
export type RoundResult = components["schemas"]["RoundResult"];
export type FunFactHome = components["schemas"]["FunFactHome"];

export const GAMES: readonly { game: Game; title: string; how: string }[] = [
  { game: "meaning_match", title: "Meaning Match", how: "See a word, pick its meaning." },
  { game: "fill_blank", title: "Fill the Blank", how: "Pick the word that fits the sentence." },
  { game: "scramble", title: "Word Scramble", how: "Unscramble the letters and type the word." },
];

export function gameTitle(game: Game): string {
  return GAMES.find((g) => g.game === game)?.title ?? "Fun Fact";
}

/** What is sent for a round: a choice or a typed word per question; blanks are left out. */
export function answersToSend(
  answers: Record<number, number | string>,
): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [position, answer] of Object.entries(answers)) {
    if (typeof answer === "number") out[position] = answer;
    else if (answer.trim() !== "") out[position] = answer.trim().slice(0, 60);
  }
  return out;
}

export function canPlay(home: FunFactHome, game: Game, mode: Mode): boolean {
  const state = home.games.find((g) => g.game === game);
  if (!state || home.rounds_left <= 0) return false;
  return mode === "week" ? state.can_play_week : state.can_play;
}

/** The line under the score: what this round did for the day's points. */
export function pointsLine(result: RoundResult): string {
  if (result.points_earned > 0) {
    return `+${result.points_earned} ${result.points_earned === 1 ? "point" : "points"}`;
  }
  return result.score > 0
    ? "No points: only your first 5 rounds of the day earn points."
    : "No points this round.";
}
