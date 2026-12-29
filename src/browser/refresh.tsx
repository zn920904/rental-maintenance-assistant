"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// Loads the data of the page again while something is going on. Nothing that is open or focused is lost.
export function Refresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
