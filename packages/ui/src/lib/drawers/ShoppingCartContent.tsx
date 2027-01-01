import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import { Minus, Plus, Trash2, X } from "lucide-react";
import { useCart } from "react-use-cart";
import CheckoutButton from "../buttons/checkout/CheckoutButton";

export type CartItem = {
  id: number;
  name: string;
  price: number;
  quantity: number;
  image: string;
};
type ShoppingCartContentProps = { isOpen: boolean; onClose: () => void };

export function ShoppingCartContent({
  isOpen,
  onClose,
}: ShoppingCartContentProps) {
  const {
    items,
    updateItemQuantity,
    removeItem,
    isEmpty,
    cartTotal,
    totalItems,
  } = useCart();
  return (
    <Dialog open={isOpen} onClose={onClose} className="relative z-[100]">
      <DialogBackdrop className="fixed inset-0 bg-black/50" />
      <DialogPanel
        transition
        className="buyer buyer-panel fixed inset-y-0 right-0 flex w-full max-w-[390px] flex-col gap-4 overflow-y-auto overscroll-contain p-5 pt-[max(20px,env(safe-area-inset-top))] pb-[max(20px,env(safe-area-inset-bottom))] data-closed:translate-x-full"
      >
        <div className="flex items-center justify-between border-(--border) border-b pb-3">
          <DialogTitle className="font-bold text-2xl">Your cart</DialogTitle>
          <button
            type="button"
            aria-label="Close shopping cart"
            className="grid size-11 place-items-center"
            onClick={onClose}
          >
            <X />
          </button>
        </div>
        <output className="sr-only" aria-live="polite">
          {isEmpty
            ? "Your cart is empty"
            : `${totalItems} ${totalItems === 1 ? "item" : "items"}, subtotal $${cartTotal.toFixed(2)}`}
        </output>
        {isEmpty ? (
          <div className="my-auto space-y-5 text-center">
            <p>Your cart is empty</p>
            <button
              type="button"
              className="buyer-action rounded-xl px-6 font-semibold"
              onClick={onClose}
            >
              Continue shopping
            </button>
          </div>
        ) : (
          <>
            <ul className="grow">
              {items.map((item) => (
                <li
                  key={item.id}
                  className="mb-4 flex gap-3 border-(--border) border-b pb-4"
                >
                  {item.image && (
                    <img
                      src={item.image}
                      alt=""
                      className="size-20 rounded-lg bg-(--media) object-contain"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <h3 className="font-bold [overflow-wrap:anywhere]">
                      {item.name}
                    </h3>
                    <p className="text-sm">${item.price.toFixed(2)}</p>
                    <div className="mt-2 flex flex-wrap items-center">
                      <button
                        type="button"
                        className="grid size-11 place-items-center"
                        aria-label={"Decrease " + item.name}
                        disabled={(item.quantity ?? 1) <= 1}
                        onClick={() =>
                          updateItemQuantity(item.id, (item.quantity ?? 1) - 1)
                        }
                      >
                        <Minus size={16} />
                      </button>
                      <span className="min-w-5 text-center">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        className="grid size-11 place-items-center"
                        aria-label={"Increase " + item.name}
                        onClick={() =>
                          updateItemQuantity(item.id, (item.quantity ?? 1) + 1)
                        }
                      >
                        <Plus size={16} />
                      </button>
                      <button
                        type="button"
                        className="ml-auto grid size-11 place-items-center"
                        aria-label={"Remove " + item.name}
                        onClick={() => removeItem(item.id)}
                      >
                        <Trash2 size={18} />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex justify-between font-bold text-lg">
              <span>Subtotal</span>
              <span>${cartTotal.toFixed(2)}</span>
            </div>
            <p className="text-(--muted-foreground) text-sm">
              Shipping calculated at checkout
            </p>
            <CheckoutButton onClick={onClose} />
            <button
              type="button"
              className="min-h-11 text-(--primary)"
              onClick={onClose}
            >
              Continue shopping
            </button>
          </>
        )}
      </DialogPanel>
    </Dialog>
  );
}
