import { useRef, type ReactNode } from "react";
import { motion } from "motion/react";
import { useDialog } from "../lib/useDialog";
import { IconClose } from "./Icons";

interface SheetProps {
  title: string;
  kicker?: string;
  onClose: () => void;
  children: ReactNode;
}

/** A small card that rises from the bottom edge for secondary actions. */
export function Sheet({ title, kicker, onClose, children }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <motion.div
      className="scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      onClick={onClose}
    >
      <motion.div
        ref={ref}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        initial={{ y: "105%" }}
        animate={{ y: 0 }}
        exit={{ y: "105%" }}
        transition={{ type: "spring", damping: 34, stiffness: 340 }}
      >
        <header className="sheet__head">
          <div>
            {kicker && <p className="kicker">{kicker}</p>}
            <h2 className="sheet__title">{title}</h2>
          </div>
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>
            <IconClose />
          </button>
        </header>
        <div className="sheet__body">{children}</div>
      </motion.div>
    </motion.div>
  );
}
