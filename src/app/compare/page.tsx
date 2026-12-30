import { Suspense } from "react";
import { Swords } from "lucide-react";
import GradientText from "@/components/ui/GradientText";
import Comparison from "./Comparison";

export default function ComparePage() {
  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:space-y-6 sm:py-7">
      <h1 className="flex items-center justify-center gap-2 text-2xl font-bold md:text-3xl">
        <Swords aria-hidden="true" className="size-6 text-sky-500" />
        <GradientText text="Compare games" gradient="linear-gradient(90deg, #0ea5e9 0%, #38bdf8 25%, #7dd3fc 50%, #38bdf8 75%, #0ea5e9 100%)" />
      </h1>
      <noscript>Enable JavaScript to select games and compare their scores.</noscript>
      <Suspense fallback={<p role="status" className="text-center">Loading comparison...</p>}>
        <Comparison />
      </Suspense>
    </div>
  );
}
