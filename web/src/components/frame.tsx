import { Menu, NavBar } from 'stylesheet/react';
import type { User } from '../api.js';
import { Avatar } from './shared.js';

/** The menu bar on top of both pages. */
export function TopBar({
  user,
  atHome,
  onHome,
  onLogout,
}: {
  user: User;
  atHome?: boolean;
  onHome: () => void;
  onLogout: () => void;
}): JSX.Element {
  return (
    <NavBar
      name="Tripsheet"
      logo={
        <span className="ts-mark" aria-hidden="true">
          t
        </span>
      }
      nav={[{ label: 'Trips', href: '/', current: atHome }]}
      onSelect={onHome}
    >
      <Avatar name={user.display_name} userId={user.id} size={30} />
      <Menu
        label={user.display_name}
        variant="ghost"
        end
        items={[{ label: 'Log out', onSelect: onLogout }]}
      />
    </NavBar>
  );
}
