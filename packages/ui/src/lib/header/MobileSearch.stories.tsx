import type { Meta, StoryObj } from "@storybook/react";
import { withRouterProvider } from "../providers/router";
import { MobileSearch } from "./MobileSearch";
import { PhotoSearchContext } from "./PhotoSearchButton";

const RoutedSearch = withRouterProvider(MobileSearch);
const meta = {
  title: "Buyer/Mobile search",
  component: MobileSearch,
  args: {
    lookup: async (params) =>
      [
        { id: 1, name: "Golf ball" },
        { id: 2, name: "Golf gloves" },
      ].filter((p) =>
        p.name
          .toLowerCase()
          .includes(params.get("search")?.toLowerCase() ?? ""),
      ),
  },
  render: (args) => (
    <div className="buyer min-h-screen">
      <header className="flex flex-wrap items-center justify-between px-4 py-2">
        <strong className="flex h-11 items-center text-xl">ProjectX</strong>
        <RoutedSearch {...args} />
      </header>
      <main className="m-4 rounded-2xl bg-(--muted) p-6">
        <h2 className="font-bold text-lg">Explore products</h2>
        <p>
          At mobile width, search for golf. Tap the blurred page to dismiss.
        </p>
      </main>
    </div>
  ),
} satisfies Meta<typeof MobileSearch>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Catalog: Story = {};
export const Profile: Story = { args: { compact: true } };
export const Photo: Story = {
  decorators: [
    (Story) => (
      <PhotoSearchContext value={() => {}}>
        <Story />
      </PhotoSearchContext>
    ),
  ],
};
export const Dark: Story = {
  decorators: [
    (Story) => (
      <div data-theme="dark">
        <Story />
      </div>
    ),
  ],
};
