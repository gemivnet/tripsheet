import type { ReactNode } from 'react';
import { Dialog, Menu, NavBar } from 'stylesheet/react';
import type { User } from '../api.js';
import { Avatar } from './shared.js';

/** The menu bar on top of both pages. Its links are ordinary links, kept inside the SPA here. */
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
    <div
      onClick={(e) => {
        const modified = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
        if (modified || !(e.target as Element).closest('a')) return;
        e.preventDefault();
        onHome();
      }}
    >
      <NavBar
        name="Tripsheet"
        logo={
          <span className="ts-mark" aria-hidden="true">
            t
          </span>
        }
        nav={[{ label: 'Trips', href: '/', current: atHome }]}
      >
        <Avatar name={user.display_name} userId={user.id} size={30} />
        <Menu
          label={user.display_name}
          variant="ghost"
          end
          items={[{ label: 'Log out', onSelect: onLogout }]}
        />
      </NavBar>
    </div>
  );
}

/** The design system's dialog, plus closing on a press outside it. */
export function AppDialog({
  title,
  onClose,
  actions,
  children,
}: {
  title: string;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      onMouseDown={(e) => {
        // A press on the backdrop is reported on the dialog itself, outside its box.
        if (!(e.target instanceof HTMLDialogElement)) return;
        const r = e.target.getBoundingClientRect();
        const inside =
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom;
        if (!inside) onClose();
      }}
    >
      <Dialog open title={title} onClose={onClose} actions={actions}>
        {children}
      </Dialog>
    </div>
  );
}
