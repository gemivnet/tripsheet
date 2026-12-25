import { useState } from 'react';
import { api, type Participant } from '../api.js';
import { cssVars } from './shared.js';
import { Icon } from 'stylesheet/react';

/**
 * Trip-level participant manager — a row of colored chips with a "+"
 * to add and a small popover to rename / recolor / delete an existing
 * one. The actual per-item attendance is set in the item editor; this
 * just owns the master list.
 */
export function ParticipantRibbon({
  tripId,
  participants,
  onChanged,
  filter,
  onFilter,
}: {
  tripId: number;
  participants: Participant[];
  onChanged: () => void;
  /** The participant the timeline is narrowed to, or null for everyone. */
  filter: number | null;
  onFilter: (participantId: number | null) => void;
}): JSX.Element {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Participant | null>(null);

  const addOne = async (): Promise<void> => {
    if (!name.trim()) {
      setAdding(false);
      return;
    }
    const hue = Math.floor(Math.random() * 360);
    await api.addParticipant(tripId, { display_name: name.trim(), color_hue: hue });
    setName('');
    setAdding(false);
    onChanged();
  };

  return (
    <div className="ts-people">
      {participants.map((p) => (
        <button
          key={p.id}
          onClick={() => setEditing(p)}
          title={
            filter === p.id ? `${p.display_name} (timeline shows only their items)` : p.display_name
          }
          className="ts-person"
          data-on={filter === p.id ? '' : undefined}
          style={cssVars({ '--hue': p.color_hue ?? 200 })}
        >
          {initials(p.display_name)}
        </button>
      ))}
      {adding ? (
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void addOne()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void addOne();
            if (e.key === 'Escape') {
              setName('');
              setAdding(false);
            }
          }}
          placeholder="Name"
          className="ss-input ts-person-name"
        />
      ) : (
        <button
          onClick={() => setAdding(true)}
          title="Add a participant"
          aria-label="Add a participant"
          className="ss-btn ss-btn-sm ts-person-add"
        >
          <Icon name="plus" size={15} />
        </button>
      )}
      {editing && (
        <ParticipantEditPopover
          participant={editing}
          filtered={filter === editing.id}
          onFilter={(on) => {
            onFilter(on ? editing.id : null);
            setEditing(null);
          }}
          onClose={() => setEditing(null)}
          onChanged={() => {
            onChanged();
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function ParticipantEditPopover({
  participant,
  filtered,
  onFilter,
  onClose,
  onChanged,
}: {
  participant: Participant;
  /** Whether the timeline is currently narrowed to this participant. */
  filtered: boolean;
  onFilter: (on: boolean) => void;
  onClose: () => void;
  onChanged: () => void;
}): JSX.Element {
  const [name, setName] = useState(participant.display_name);
  const [hue, setHue] = useState(participant.color_hue ?? 200);
  const [confirmDel, setConfirmDel] = useState(false);

  const save = async (): Promise<void> => {
    await api.updateParticipant(participant.id, { display_name: name, color_hue: hue });
    onChanged();
  };
  const remove = async (): Promise<void> => {
    if (!confirmDel) {
      setConfirmDel(true);
      setTimeout(() => setConfirmDel(false), 3000);
      return;
    }
    await api.deleteParticipant(participant.id);
    onChanged();
  };

  return (
    <div onClick={onClose} className="ts-catcher">
      <div onClick={(e) => e.stopPropagation()} className="ss-panel ts-edit-person">
        <input value={name} onChange={(e) => setName(e.target.value)} className="ss-input" />
        <input
          type="range"
          min={0}
          max={360}
          step={5}
          value={hue}
          onChange={(e) => setHue(Number(e.target.value))}
        />
        <div className="ss-row">
          <div className="ts-person" style={cssVars({ '--hue': hue })}>
            {initials(name)}
          </div>
          <span className="ss-muted ss-small">preview</span>
        </div>
        <button onClick={() => onFilter(!filtered)} className="ss-btn ss-btn-sm ts-left">
          {filtered
            ? 'Show everyone on the timeline'
            : `Show only ${participant.display_name}'s items`}
        </button>
        <div className="ss-row">
          <button onClick={() => void save()} className="ss-btn ss-btn-sm ss-btn-primary">
            Save
          </button>
          <button
            onClick={() => void remove()}
            className={
              confirmDel ? 'ss-btn ss-btn-sm ss-btn-delete' : 'ss-btn ss-btn-sm ss-btn-danger'
            }
          >
            {confirmDel ? 'Click again' : 'Remove'}
          </button>
          <div className="ts-grow" />
          <button onClick={onClose} className="ss-btn ss-btn-sm ss-btn-ghost">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase();
}
