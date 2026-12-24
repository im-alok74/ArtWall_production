// A root fallback so a slow page shows a quiet "Loading…" straight away
// instead of leaving the previous page frozen on screen after a click.
// Sections with their own loading.tsx (discover, studio, admin) keep theirs.
export { RouteLoading as default } from "@/components/layout/route-states";
