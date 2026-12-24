import { motion, useReducedMotion } from "framer-motion";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

export type BuyerActionProps = {
  name: string;
  compact?: boolean;
  quantity?: number;
  unavailable?: boolean;
  onAdd: () => void | Promise<void>;
};

function Confirmation({
  compact,
  label,
}: {
  compact?: boolean;
  label: string;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.span
      className="inline-flex items-center justify-center gap-1"
      initial={reduce ? false : { opacity: 0.5, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
    >
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
      >
        <motion.path
          d="M4 12.5 9.5 18 20 6"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={reduce ? false : { pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.26, ease: "easeOut" }}
        />
      </svg>
      <span>{compact ? "Added" : label}</span>
    </motion.span>
  );
}

export function BuyerAction({
  name,
  compact,
  quantity = 1,
  unavailable,
  onAdd,
}: BuyerActionProps) {
  const [state, setState] = useState<"idle" | "pending" | "added" | "error">(
    "idle",
  );
  const [addedQuantity, setAddedQuantity] = useState(1);
  const locked = state === "pending" || state === "added";
  const success = state === "added" && !unavailable;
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
        added:
          addedQuantity === 1
            ? "Added to cart"
            : `${addedQuantity} added to cart`,
        error: "Try again",
      }[state];
  async function add() {
    if (locked || unavailable) return;
    setState("pending");
    try {
      await onAdd();
      setAddedQuantity(quantity);
      setState("added");
    } catch {
      setState("error");
    }
  }
  return (
    <div
      className={
        compact
          ? "ml-auto flex w-[74px] shrink-0 justify-end"
          : "min-w-0 flex-1"
      }
    >
      <button
        type="button"
        aria-label={compact ? `${label} · ${name}` : undefined}
        disabled={unavailable}
        aria-disabled={locked || unavailable}
        aria-busy={state === "pending"}
        onClick={add}
        className={
          compact
            ? `flex min-h-11 min-w-11 items-center justify-center rounded-full border border-(--primary) text-xs ${success ? "w-full bg-(--primary) font-semibold text-(--primary-foreground)" : "px-2 text-(--primary) hover:bg-(--accent)"}`
            : "buyer-action aria-disabled:no-underline! flex w-full items-center justify-center rounded-xl px-2 font-bold text-sm"
        }
      >
        {compact && state === "idle" && !unavailable ? (
          <Plus aria-hidden size={20} />
        ) : success ? (
          <Confirmation compact={compact} label={label} />
        ) : (
          label
        )}
      </button>
      <output className="sr-only">
        {state === "error"
          ? `Could not add ${name}`
          : success
            ? `${addedQuantity > 1 ? `${addedQuantity} × ` : ""}${name} added to cart`
            : ""}
      </output>
    </div>
  );
}
