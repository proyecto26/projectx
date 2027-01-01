import type { ShippingAddressDto } from "@projectx/models";

export type AddressDraft = Partial<ShippingAddressDto>;
type Owner = { referenceId: string; email?: string };

const KEY = "buyer:checkout-address";

// Keep one address, in this tab only. It belongs to one buyer and one checkout,
// so another account on the same device never sees it.
const ownerOf = ({ referenceId, email }: Owner) => `${referenceId}:${email}`;

export function saveAddressDraft(owner: Owner, address: AddressDraft) {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify({ owner: ownerOf(owner), address }),
    );
  } catch {
    /* Storage may be disabled. */
  }
}

export function readAddressDraft(owner: Owner): AddressDraft {
  try {
    const draft = JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
    return draft.owner === ownerOf(owner) ? draft.address : {};
  } catch {
    return {};
  }
}

export function clearAddressDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* Nothing was stored if storage is unavailable. */
  }
}
