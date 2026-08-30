import Link from 'next/link';
import { Shell, ErrorPanel } from '@/components/Shell';

/** Keeps a mistyped URL inside the cabinet rather than on Next's default page. */
export default function NotFound() {
  return (
    <Shell>
      <ErrorPanel title="NO SUCH SCREEN" detail="That address is not part of the game." />
      <Link
        href="/"
        className="hud mt-4 bg-phosphor px-4 py-3 text-center text-xs text-void hover:bg-phosphor-dim"
      >
        BACK TO START
      </Link>
    </Shell>
  );
}
