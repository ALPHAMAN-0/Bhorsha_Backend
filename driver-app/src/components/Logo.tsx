/** The Bhorsha shield with the name in both languages. */
export function Logo() {
  return (
    <div className="logo">
      <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
        <path
          fill="currentColor"
          d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
        />
        <path
          fill="none"
          stroke="#fff"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="m8.6 12.2 2.4 2.4 4.6-4.8"
        />
      </svg>
      <span className="logo-name">
        Bhorsha
        <span lang="bn">ভরসা</span>
      </span>
    </div>
  );
}
