export function TrendChart({
  period = 'Last 6 months',
  label = 'Material movement',
}: {
  period?: string
  label?: string
}) {
  const recent = period === 'Last 3 months'
  const labels = recent ? ['Sep', 'Oct', 'Nov'] : ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov']
  const primary = recent
    ? 'M50 116 C135 78 160 92 205 70 S295 51 360 28'
    : 'M50 143 C81 149 94 126 112 119 S155 95 174 111 S216 116 236 88 S276 53 298 70 S339 61 360 33'
  const secondary = recent
    ? 'M50 149 C136 116 156 141 205 110 S299 87 360 76'
    : 'M50 164 C85 163 100 152 112 147 S148 133 174 139 S212 132 236 128 S272 103 298 112 S334 97 360 92'
  return (
    <div className="trend-chart">
      <div className="legend">
        <span>
          <i /> Demand
        </span>
        <span>
          <i /> Stock issues
        </span>
      </div>
      <svg viewBox="0 0 380 218" role="img" aria-label={label + ', demand and stock issues trending upward'}>
        {[36, 69, 102, 135, 168].map((y, index) => (
          <g key={y}>
            <text x="3" y={y + 4}>
              {[800, 600, 400, 200, 0][index]}
            </text>
            <path
              d={'M37 ' + y + 'H370'}
              stroke="#e3e8e2"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
        <path d={primary + ' L360 168 H50 Z'} fill="#e8f2eb" />
        <path
          d={secondary}
          fill="none"
          stroke="#a66508"
          strokeWidth="2"
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={primary}
          fill="none"
          stroke="#22694f"
          strokeWidth="2.5"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
        {labels.map((month, index) => (
          <text key={month} x={50 + (310 * index) / (labels.length - 1)} y="191" textAnchor="middle">
            {month}
          </text>
        ))}
      </svg>
    </div>
  )
}

export function Bars({ rows }: { rows: { label: string; value: number; display?: string }[] }) {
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
