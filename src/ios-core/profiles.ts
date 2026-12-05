// FD-LAYOUTPROFILES §7 (the app): the site's own profile rules for the grid of the Grafice screen, so a profile saved
// on one reads the same on the other: the screen as a profile (its shown charts, each one's indicators normalised as
// the server keeps them) and whether the screen still shows the profile loaded („modificat” when not).
import { chartOwnSchema } from '../shared/chart-own.ts';
import { profileFromScreen, profileLayoutSchema, sameAsProfile, type ProfileLayout, type ScreenLike } from '../shared/layout-profiles.ts';

type ProfilesArgs = { op: 'fromScreen'; screen: ScreenLike; common: unknown } | { op: 'same'; screen: ScreenLike; profile: unknown; common: unknown };

export function profilesCall(args: ProfilesArgs): ProfileLayout | boolean {
  const common = chartOwnSchema.parse(args.common ?? {});
  if (args.op === 'fromScreen') return profileFromScreen(args.screen, common);
  const p = profileLayoutSchema.safeParse(args.profile);
  return p.success && sameAsProfile(args.screen, p.data, common);
}
