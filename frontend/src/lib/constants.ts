export const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
  "International",
] as const;

export const CANDIDATE_INTEREST_CATEGORIES = [
  { id: "Geopolitics", label: "Geopolitics", icon: "public" },
  { id: "Finance", label: "Finance", icon: "account_balance" },
  { id: "Consulting", label: "Consulting", icon: "cases" },
  { id: "Marketing", label: "Marketing", icon: "campaign" },
  { id: "Operations", label: "Operations", icon: "conveyor_belt" },
  { id: "Product Management", label: "Product Management", icon: "inventory_2" },
  { id: "Data Analytics", label: "Data Analytics", icon: "query_stats" },
  { id: "Startups", label: "Startups", icon: "rocket_launch" },
  { id: "Economics", label: "Economics", icon: "trending_up" },
  { id: "Technology", label: "Technology", icon: "computer" },
  { id: "Social Impact", label: "Social Impact", icon: "volunteer_activism" },
  { id: "Public Policy", label: "Public Policy", icon: "gavel" },
  { id: "Sports", label: "Sports", icon: "sports_cricket" },
] as const;

export const NEWS_CATEGORIES = [
  { key: "economy", label: "Economy", icon: "trending_up" },
  { key: "finance", label: "Finance", icon: "account_balance" },
  { key: "geopolitics", label: "Geopolitics", icon: "public" },
  { key: "technology", label: "Technology", icon: "memory" },
  { key: "social_policy", label: "Social Policy", icon: "groups" },
  { key: "environment", label: "Environment", icon: "eco" },
  { key: "sports", label: "Sports", icon: "sports_cricket" },
] as const;

export const PERSONA_DISPLAY_NAMES: Record<string, string> = {
  iim_a: "IIM Ahmedabad",
  iim_b: "IIM Bangalore",
  iim_c: "IIM Calcutta",
  iim_l: "IIM Lucknow",
  iim_general: "General IIM",
  skeptic: "Skeptic",
  academic: "Academic",
  friendly_trap: "Friendly Trap",
  mixed: "Mixed",
};

export function formatPersonaLabel(
  persona?: string | null,
  withPanelSuffix: boolean = false
): string {
  if (!persona) return withPanelSuffix ? "Mock Interview" : "General";
  const mapped =
    PERSONA_DISPLAY_NAMES[persona] ??
    persona.charAt(0).toUpperCase() + persona.slice(1).replace(/_/g, " ");
  return withPanelSuffix ? `${mapped} Panel` : mapped;
}

export const DEEPGRAM_VOICES = [
  { id: "aura-asteria-en", name: "Asteria (Female)" },
  { id: "aura-luna-en", name: "Luna (Female)" },
  { id: "aura-hera-en", name: "Hera (Female)" },
  { id: "aura-orion-en", name: "Orion (Male)" },
  { id: "aura-arcas-en", name: "Arcas (Male)" },
] as const;

export const INTERVIEW_STAGES = [
  "warmup",
  "core_questioning",
  "pressure_round",
  "revisit",
  "closing",
] as const;

export const STAGE_LABELS: Record<string, string> = {
  warmup: "Warmup",
  core_questioning: "Core Questioning",
  pressure_round: "Pressure Round",
  revisit: "Revisit",
  closing: "Closing",
  completed: "Completed",
};
