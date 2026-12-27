import type { Meta, StoryObj } from "@storybook/react";
import { PhotoSearchButton, PhotoSearchContext } from "./PhotoSearchButton";

const meta = {
  title: "Buyer/Photo search button",
  component: PhotoSearchButton,
  render: (args) => (
    <PhotoSearchContext value={(photo) => window.alert(photo.name)}>
      <div className="buyer p-6">
        <PhotoSearchButton {...args} />
      </div>
    </PhotoSearchContext>
  ),
} satisfies Meta<typeof PhotoSearchButton>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Icon: Story = {};
export const SignedOut: Story = {
  render: () => (
    <PhotoSearchContext value="/login">
      <div className="buyer p-6">
        <PhotoSearchButton />
      </div>
    </PhotoSearchContext>
  ),
};
export const Text: Story = {
  args: {
    children: "Choose a photo",
    className: "min-h-11 font-bold text-(--primary) underline",
  },
};
