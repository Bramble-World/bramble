import { dealtCast, type CastStanding } from '../cast-kind';
import { FAMILY } from './ingredients/family';

/**
 * What kind of person someone in a dealt cast is and how old, from the
 * family they were dealt with and what the deal calls them: `dealtCast`'s
 * reading of the words, with the age the family itself gives when it says one
 * (`FamilyMember.yearsOlder`), so the card and the People page agree.
 */
export function dealtStanding(
  familyId: string | null | undefined,
  relationship: string | null | undefined
): CastStanding {
  const read = dealtCast(relationship);
  const member = FAMILY.find((family) => family.id === familyId)?.cast.find(
    (one) => one.relationship === relationship
  );
  return member?.yearsOlder === undefined ? read : { ...read, bornAtAge: -member.yearsOlder };
}
