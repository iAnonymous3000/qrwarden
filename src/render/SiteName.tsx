// Prefer label boundaries when space is tight. A break opportunity adds
// no punctuation or whitespace to the address a person selects or copies.
export function SiteName({ host }: { host: string }) {
  return <>{host.split(".").map((label, index) => (
    <>{index > 0 && <>.<wbr /></>}{label}</>
  ))}</>;
}
