/** On every page: nobody should mistake this for a place where real money moves. */
export function SandboxBanner() {
  return (
    <div
      role="note"
      className="bg-amber-400 px-4 py-2 text-center text-sm font-medium text-amber-950"
    >
      Sandbox only. No real money moves here: Birr Rail is a portfolio project, not a licensed
      payment service.
    </div>
  );
}
