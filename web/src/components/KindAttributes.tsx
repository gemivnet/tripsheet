import { useEffect, useRef, useState } from 'react';
import { Field } from 'stylesheet/react';
import { api, type ItemKind, type KindDef, type KindFieldDef } from '../api.js';

let kindsCache: KindDef[] | null = null;

/**
 * Per-kind structured-attribute form. Renders fields defined by the
 * server's `/api/trips/item-kinds` registry.
 *
 * Two modes:
 *  - **Edit mode** (`mode='edit'`): commits each change to the API
 *    (debounced 300ms) so the timeline updates live as you type.
 *  - **Add mode** (`mode='add'`): just calls `onChange(attrs)` so the
 *    parent's form-state holds the values until the user clicks "Add."
 */
export type KindAttrsMode =
  | {
      mode: 'edit';
      itemId: number;
      updateItem: (id: number, patch: { attributes?: Record<string, unknown> }) => Promise<unknown>;
    }
  | { mode: 'add'; onChange: (attrs: Record<string, unknown>) => void };

export function KindAttributes({
  kind,
  initialAttrs,
  control,
}: {
  kind: ItemKind;
  initialAttrs: Record<string, unknown>;
  control: KindAttrsMode;
}): JSX.Element | null {
  const [kinds, setKinds] = useState<KindDef[] | null>(kindsCache);
  const [attrs, setAttrs] = useState<Record<string, unknown>>(initialAttrs);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Re-sync local state when the parent swaps to a different item.
  useEffect(() => {
    setAttrs(initialAttrs);
  }, [JSON.stringify(initialAttrs)]);
  useEffect(() => {
    if (kindsCache) return;
    void api.listItemKinds().then((r) => {
      kindsCache = r.kinds;
      setKinds(r.kinds);
    });
  }, []);

  const def = kinds?.find((k) => k.kind === kind);
  if (!def || def.fields.length === 0) return null;

  const commit = (newAttrs: Record<string, unknown>): void => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (control.mode === 'edit') {
      void control.updateItem(control.itemId, { attributes: newAttrs });
    } else {
      control.onChange(newAttrs);
    }
  };

  const setField = (name: string, raw: unknown, immediate: boolean): void => {
    setAttrs((prev) => {
      const next = { ...prev, [name]: raw };
      if (immediate || control.mode === 'add') {
        commit(next);
      } else {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => commit(next), 300);
      }
      return next;
    });
  };

  return (
    <div className="ss-field ts-block">
      <div className="ss-row ss-label">
        <span>{def.label} details</span>
        {def.hint && <span className="ss-hint ts-grow">{def.hint}</span>}
      </div>
      <div className="ts-two">
        {def.fields.map((field) => (
          <FieldInput
            key={field.name}
            field={field}
            value={attrs[field.name]}
            onChange={(v) => setField(field.name, v, field.type === 'select')}
            onFlush={() => commit(attrs)}
          />
        ))}
      </div>
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
  onFlush,
}: {
  field: KindFieldDef;
  value: unknown;
  onChange: (v: unknown) => void;
  onFlush: () => void;
}): JSX.Element {
  const v = value == null ? '' : String(value);

  if (field.type === 'select' && field.options) {
    return (
      <div className={field.name === 'address' ? 'ts-wide' : undefined}>
        <Field
          label={field.label}
          options={[
            { value: '', label: '—' },
            ...field.options.map((o) => ({ value: o, label: o })),
          ]}
          value={v}
          onChange={(e) => {
            onChange(e.target.value || undefined);
          }}
        />
      </div>
    );
  }

  const inputType =
    field.type === 'time'
      ? 'time'
      : field.type === 'date'
        ? 'date'
        : field.type === 'number'
          ? 'number'
          : 'text';

  const transform = (raw: string): unknown => {
    if (raw === '') return undefined;
    if (field.type === 'number') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    }
    if (field.type === 'iata') return raw.toUpperCase();
    return raw;
  };

  const wide = ['address', 'venue_name', 'property_name'].includes(field.name);
  const iata = field.type === 'iata';
  return (
    <div className={wide ? 'ts-wide' : undefined}>
      <Field
        className={iata ? 'ts-upper' : undefined}
        label={field.label}
        type={inputType}
        value={v}
        placeholder={field.placeholder}
        onChange={(e) => onChange(transform(e.target.value))}
        onBlur={onFlush}
        maxLength={iata ? 4 : undefined}
      />
    </div>
  );
}

export function parseAttrs(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}
