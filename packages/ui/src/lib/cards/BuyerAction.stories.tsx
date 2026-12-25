import type { Meta, StoryObj } from "@storybook/react";
import { BuyerAction } from "./BuyerAction";

const meta = {
  title: "Buyer/Purchase",
  component: BuyerAction,
  args: { name: "Cordless drill", onAdd: () => {} },
  decorators: [
    (Story) => (
      <div className="buyer max-w-sm p-6">
        <p className="mb-4">
          Manrope → Inter → system sans. Light #0F766E on white. Dark #5EEAD4 on
          #0A0A0B. Tab to focus, press to add.
        </p>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof BuyerAction>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Dark: Story = {
  decorators: [
    (Story) => (
      <div data-theme="dark">
        <Story />
      </div>
    ),
  ],
};
export const QuickAdd: Story = { args: { compact: true } };
export const Unavailable: Story = { args: { unavailable: true } };
export const Pending: Story = {
  args: {
    onAdd: () => new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  },
};
export const Failure: Story = {
  args: {
    onAdd: async () => {
      throw new Error("Unavailable");
    },
  },
};
export const Multiple: Story = { args: { quantity: 3 } };
