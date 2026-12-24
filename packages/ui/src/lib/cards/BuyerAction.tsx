import { Check, Plus } from "lucide-react";
import { useEffect, useState } from "react";

export type BuyerActionProps = {
  name: string;
  compact?: boolean;
  unavailable?: boolean;
  onAdd: () => void | Promise<void>;
};

export function BuyerAction({
  name,
  compact,
  unavailable,
  onAdd,
}: BuyerActionProps) {
  const [state, setState] = useState<"idle" | "pending" | "added" | "error">(
    "idle",
  );
  useEffect(() => {
    if (state !== "added") return;
    const timer = setTimeout(() => setState("idle"), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  const label = unavailable
    ? "Unavailable"
    : {
        idle: "Add to cart",
        pending: "Adding…",
        added: "Added",
        error: "Try again",
      }[state];
  async function add() {
    if (state === "pending" || unavailable) return;
    setState("pending");
    try {
      await onAdd();
      setState("added");
    } catch {
      setState("error");
    }
  }
  return (
    <div className={compact ? "shrink-0" : "min-w-0 flex-1"}>
      <button
        type="button"
        aria-label={compact ? label + " · " + name : undefined}
        disabled={unavailable || state === "pending"}
        onClick={add}
        className={
          compact
            ? "flex min-h-11 min-w-11 items-center justify-center rounded-full border border-(--primary) px-2 text-(--primary) text-xs hover:bg-(--accent)"
            : "buyer-action w-full rounded-xl px-2 font-bold text-sm"
        }
      >
        {compact && state === "idle" && !unavailable ? (
          <Plus aria-hidden size={20} />
        ) : compact && state === "added" ? (
          <Check aria-hidden size={20} />
        ) : (
          label
        )}
      </button>
      <output className="sr-only">
        {state === "error"
          ? "Could not add " + name
          : state === "added"
            ? name + " added to cart"
            : ""}
      </output>
    </div>
  );
}
