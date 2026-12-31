interface Props {
  /** 'YYYY-MM-DD', or '' for no limit. */
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  /** One under the other, in line with the filters around them, where there's no room side by side (the chat list). */
  stacked?: boolean;
}

/** From and to dates, and "Any date" to clear them: every screen's date filter. */
export default function DateRange({ from, to, onChange, stacked = false }: Props) {
  const label = stacked ? 'w-28 flex-shrink-0' : undefined;
  return (
    <div style={{ display: 'flex', gap: stacked ? 8 : 10, ...(stacked ? { flexDirection: 'column' } : { alignItems: 'center', flexWrap: 'wrap' }) }}>
      <label style={labelStyle}>
        <span className={label}>From</span>
        <input type="date" value={from} onChange={e => onChange({ from: e.target.value, to })} style={stacked ? { ...inputStyle, flex: 1, minWidth: 0 } : inputStyle} />
      </label>
      <label style={labelStyle}>
        <span className={label}>{stacked ? 'To' : 'to'}</span>
        <input type="date" value={to} onChange={e => onChange({ from, to: e.target.value })} style={stacked ? { ...inputStyle, flex: 1, minWidth: 0 } : inputStyle} />
      </label>
      {(from || to) && (
        <button onClick={() => onChange({ from: '', to: '' })} className={`text-sm text-accent hover:underline${stacked ? ' self-end' : ''}`}>
          Any date
        </button>
      )}
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 14,
  color: 'var(--text-secondary)',
};

const inputStyle: React.CSSProperties = {
  height: 36,
  padding: '0 10px',
  border: '1px solid var(--border-default)',
  borderRadius: 10,
  background: 'var(--bg-surface)',
  color: 'var(--text-primary)',
  fontSize: 14,
  fontFamily: 'inherit',
  outline: 'none',
};
