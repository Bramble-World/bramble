/**
 * Someone the player gave no name, only who they are to them ("a guy from
 * class", "your ex"): a ChatGPT link's fallback (the user's call, 2026-12-07).
 * They are never given an invented name, so their role is their name, on their
 * `persons` row, in a story's cast, as a text's sender and on People.
 *
 * Told apart by the name itself, with no stored flag: a role name is always
 * lowercase and always more than one word (`roleName` makes sure of it), and
 * a first name is neither (ChatGPT's and the writers' names are capitalised;
 * pool and recast names are invented, capitalised). A lowercase two-word name a
 * player typed ("mary jane") would read as a role, which only means it's shown
 * whole and never matched to anyone by name: the safe side. Pure, no imports.
 */

/** Whether `name` is a role standing in for a name ("a guy from class"). */
export function isRoleName(name: string): boolean {
  const trimmed = name.trim();
  return /\s/.test(trimmed) && /\p{Ll}/u.test(trimmed) && trimmed === trimmed.toLowerCase();
}

/**
 * Who someone is to the player, as the name of a person with none: their
 * relationship as given ("your ex", "a guy from class"), lowercase, on one
 * line, without trailing punctuation, at most 40 characters, and always more
 * than one word ("ex" is "your ex"), so `isRoleName` knows it. Empty when there
 * is nothing to go on.
 */
export function roleName(relationship: string | null | undefined): string {
  const role = (relationship ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:]+$/, '')
    .slice(0, 40)
    .trim();
  if (!role || /\s/.test(role)) return role;
  if (role === 'someone' || role === 'somebody') return 'someone you know';
  return `your ${role}`.slice(0, 40);
}
