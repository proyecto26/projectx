import { motion } from "framer-motion";
import { MessageCircle, Search } from "lucide-react";
import { data, Link, type LoaderFunction } from "react-router";
import { useStore } from "@/config/store";

export const loader: LoaderFunction = () => {
  return data(null, { status: 404 });
};

export default function NotFoundPage() {
  const { supportEmail } = useStore();
  return (
    <motion.div
      className="flex min-h-[80vh] flex-col items-center justify-center px-4 py-16 text-center"
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: "easeOut" }}
    >
      {/* Large 404 */}
      <motion.p
        className="select-none font-[800] text-[8rem] text-primary/15 leading-none tracking-[-4px] sm:text-[10rem]"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, delay: 0.1, ease: "easeOut" }}
        aria-hidden="true"
      >
        404
      </motion.p>

      {/* Heading */}
      <motion.h1
        className="mt-2 font-bold text-[2rem] text-base-content tracking-[-0.5px]"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.2 }}
      >
        Page not found
      </motion.h1>

      {/* Subtitle */}
      <motion.p
        className="mt-4 max-w-md text-center text-base text-base-content/60 leading-[1.6] dark:text-base-content/50"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.3 }}
      >
        Sorry, we couldn&apos;t find the page you&apos;re looking for.
        <br />
        The page may have been moved, deleted, or never existed.
      </motion.p>

      {/* Action Buttons */}
      <motion.div
        className="mt-10 flex w-full flex-col items-center gap-3 sm:flex-row sm:justify-center sm:gap-4"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.4 }}
      >
        <Link
          to="/marketplace"
          className="btn btn-primary w-full gap-2 sm:w-auto"
        >
          <Search className="h-4 w-4" />
          Browse products
        </Link>
        {supportEmail && (
          <a
            href={`mailto:${supportEmail}`}
            className="btn btn-outline w-full gap-2 sm:w-auto"
          >
            <MessageCircle className="h-4 w-4" />
            Contact support
          </a>
        )}
      </motion.div>
    </motion.div>
  );
}
