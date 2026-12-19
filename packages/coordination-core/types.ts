export type Question = { text: string; options: string[] }
export type Step = { state: string; dependsOn: number[]; kind: 'task' | 'decision'; goal: string }
export type Source = { title: string; origin: string; date: string; text: string; primary: boolean }
export type Snapshot =
  | { phase: 'clarify'; goal: string; criteria: string; answers: string[] }
  | { phase: 'plan'; steps: Step[] }
  | { phase: 'review'; goal: string }
  | { phase: 'research'; goal: string; sources: Source[] }
export type Decision = {
  question?: Question
  order?: number[]
  roles?: string[]
  followups?: { agent: 0 | 1; dependsOn: number[]; goal: string }[]
}
export type Decide = (input: Snapshot) => Decision
export type Bundle = Record<string, string>
