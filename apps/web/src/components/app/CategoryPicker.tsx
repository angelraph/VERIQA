"use client";

import { useEffect, useState } from "react";

/// What a shop sells. The first names in each group are kept as they were, so
/// profiles saved before this list grew still match an option.
export const CATEGORY_GROUPS: { group: string; items: string[] }[] = [
  { group: "Food & drink", items: ["Food & groceries", "Restaurant", "Fast food & snacks", "Bakery & pastries", "Drinks & beverages", "Fruits & vegetables", "Meat & fish", "Grains & foodstuff", "Provisions & supermarket", "Catering & small chops"] },
  { group: "Fashion & beauty", items: ["Fashion & tailoring", "Beauty & salon", "Clothing & boutique", "Shoes & bags", "Fabrics & materials", "Jewellery & accessories", "Vintage & thrift", "Barbing salon", "Hair & wigs", "Cosmetics & skincare", "Perfumes"] },
  { group: "Tech & electronics", items: ["Phones & electronics", "Phone repair", "Computers & accessories", "Airtime & data", "Electrical & solar", "Gaming"] },
  { group: "Health", items: ["Pharmacy", "Patent medicine store", "Clinic & lab", "Baby & mother care"] },
  { group: "Home & building", items: ["Furniture", "Household items", "Kitchen & utensils", "Building materials", "Plumbing & hardware", "Paint & interior"] },
  { group: "Services", items: ["Services", "Laundry & dry cleaning", "Printing & design", "Photography & video", "Events & decoration", "Cleaning", "Tutoring & lessons", "Freelance & digital work", "POS & mobile money agent"] },
  { group: "Transport & auto", items: ["Transport", "Car parts & mechanic", "Fuel & gas", "Logistics & delivery"] },
  { group: "Other trades", items: ["Books & stationery", "Kids & toys", "Gifts & crafts", "Sports & fitness", "Agriculture & farm produce", "Animal feed & pets", "Wholesale & distribution", "Market stall", "Other"] },
];

export const ALL_CATEGORIES = CATEGORY_GROUPS.flatMap((g) => g.items);
const OTHER = "__other__";

/// Dropdown with grouped options, plus "Something else" with a free text box.
export function CategoryPicker({ value, onChange, className = "input mt-1" }: { value: string; onChange: (v: string) => void; className?: string }) {
  const known = ALL_CATEGORIES.includes(value);
  const [custom, setCustom] = useState(!known && value !== "");
  useEffect(() => {
    if (value && !ALL_CATEGORIES.includes(value)) setCustom(true);
  }, [value]);

  return (
    <>
      <select
        value={custom ? OTHER : known ? value : ALL_CATEGORIES[0]}
        onChange={(e) => {
          if (e.target.value === OTHER) {
            setCustom(true);
            onChange("");
          } else {
            setCustom(false);
            onChange(e.target.value);
          }
        }}
        className={className}
      >
        {CATEGORY_GROUPS.map((g) => (
          <optgroup key={g.group} label={g.group}>
            {g.items.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </optgroup>
        ))}
        <option value={OTHER}>Something else (type it)</option>
      </select>
      {custom && (
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={40}
          placeholder="e.g. Car wash, Tailoring school"
          className={`${className} mt-2`}
          autoFocus
        />
      )}
    </>
  );
}
