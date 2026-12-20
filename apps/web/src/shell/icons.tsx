export function BrandMark() {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2 23Q7 19 12 23T22 23T33 23M4 29Q9 25 14 29T24 29T32 29" />
      <path d="M18 2Q19 10 27 11Q19 12 18 20Q17 12 9 11Q17 10 18 2Z" fill="currentColor" />
    </svg>
  );
}

const PATHS: Record<string, string> = {
  snow: 'M12 2V22M8 5L12 8 16 5M8 19L12 16 16 19M3 7L21 17M3 17L21 7M4 11L7 9 7 5M17 19V15L20 13M4 13L7 15V19M17 5V9L20 11',
  bell: 'M4 17Q6 15 6 10A6 6 0 0 1 18 10Q18 15 20 17ZM10 20Q12 22 14 20',
  clock: 'M12 2A10 10 0 1 0 12.01 2M12 6V12L16 14',
  bus: 'M4 18V6Q4 3 8 3H16Q20 3 20 6V18ZM4 12H20M7 15H8M16 15H17M7 19V21M17 19V21',
  arrow: 'M4 12H20M14 6L20 12 14 18',
  up: 'M5 19L19 5M6 5H19V18',
  replay: 'M3 10A9 9 0 1 1 5 18M3 4V10H9M11 9L15 12 11 15Z',
  device: 'M6 2H18V22H6ZM11 18H13',
  moon: 'M20 14A9 9 0 0 1 10 3A9 9 0 1 0 20 14Z',
  sun: 'M12 7A5 5 0 1 0 12.01 7M12 2V4M12 20V22M2 12H4M20 12H22M5 5L6 6M18 18L19 19M5 19L6 18M18 6L19 5',
  budget: 'M12 2A10 10 0 1 0 12.01 2M12 6V12L16 14',
  dry: 'M8 3L2 7 5 12 7 11V21H17V11L19 12 22 7 16 3Q12 10 8 3Z',
  fog: 'M2 11H22M5 15H19M8 19H16M7 8A5 5 0 0 1 17 8',
  pause: 'M8 5V19M16 5V19',
  play: 'M6 3V21L20 12Z',
  star: 'M12 2Q13.3 8.8 20 10Q13.3 11.2 12 18Q10.7 11.2 4 10Q10.7 8.8 12 2Z',
  plus: 'M12 5V19M5 12H19',
  warn: 'M12 3 2.5 19.5h19L12 3ZM12 9.5v4.5M12 16.5v.2',
  check: 'M5 12.5 9.5 17 19 7.5',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6',
};

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] ?? PATHS.clock} />
    </svg>
  );
}
