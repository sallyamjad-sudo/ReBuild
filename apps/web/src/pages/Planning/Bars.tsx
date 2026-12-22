export function Bars({
  rows,
}: {
  rows: { label: string; value: number; display?: string }[]
}) {
  const max = Math.max(1, ...rows.map((row) => Math.abs(row.value)))
  return (
    <div className="bars">
      {rows.map((row) => (
        <div key={row.label}>
          <div>
            <span>{row.label}</span>
            <strong>{row.display ?? row.value}</strong>
          </div>
          <div className="bar-track">
            <span style={{ width: (Math.abs(row.value) / max) * 100 + '%' }} />
          </div>
        </div>
      ))}
    </div>
  )
}
