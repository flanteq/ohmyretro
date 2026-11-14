export type CardRow = {
  id: string;
  column_id: string;
  author_id: string;
  parent_id: string | null;
  text: string;
  created_at: Date;
};
export type CardDetailsRow = CardRow & {
  author_name: string;
  likes: string[];
  comments_count: string;
  children_count: string;
};
// UPDATE ... RETURNING cc.* does not include the read-model aggregates.
export type MovedCardRow = CardRow & {
  old_parent: string | null;
  likes?: undefined;
  comments_count?: undefined;
  children?: undefined;
};
