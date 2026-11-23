// Phase-local visual preferences; ordinary server data delivery is unchanged.
export type BoardVisibility = {
  hide_ideas?: boolean;
  hide_votes?: boolean;
};
export const VISIBILITY_FIELDS = ['hide_ideas', 'hide_votes'] as const;
