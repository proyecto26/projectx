export function ShipTo({ address }: { address?: string | null }) {
  if (!address?.trim()) return null;
  return (
    <div className="space-y-1 text-sm">
      <h3 className="font-semibold">Ship to</h3>
      <p className="whitespace-pre-line [overflow-wrap:anywhere]">{address}</p>
    </div>
  );
}
