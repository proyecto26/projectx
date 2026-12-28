import { useMatch, useNavigate } from "react-router";
import { toast } from "react-toastify";
import { useCart } from "react-use-cart";
import { v4 as uuidv4 } from "uuid";

import Button from "../button/Button";

type CheckoutButtonProps = {
  onClick?: () => void;
};

export function CheckoutButton({ onClick }: CheckoutButtonProps) {
  const { isEmpty } = useCart();
  const navigate = useNavigate();
  const checkout = useMatch("/checkout/:referenceId");
  const handleCheckout = () => {
    if (isEmpty) {
      toast.error(
        "Your cart is empty, please add items to your cart before proceeding to checkout.",
      );
      return;
    }
    // A failed response can hide a successful start. Retry the same purchase.
    const referenceId = checkout?.params.referenceId ?? uuidv4();
    navigate(`/checkout/${referenceId}`, { replace: !!checkout });
    onClick?.();
  };

  return (
    <Button type="button" onClick={handleCheckout} className="btn btn-primary">
      Proceed to Checkout
    </Button>
  );
}

export default CheckoutButton;
