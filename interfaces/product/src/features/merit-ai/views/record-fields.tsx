import { DescriptionList, DescriptionListItem } from "@merit/ui/description-list";

import styles from "./merit-ai.module.css";

export const readableName = (name: string) => {
  const label = name.replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  return label.charAt(0).toUpperCase() + label.slice(1);
};

/** Preview and evidence values come from the tool's verified receipt, including nested edits. */
export const RecordValue = ({ value }: { value: unknown }) => {
  if (Array.isArray(value)) {
    return (
      <ul>
        {value.map((item, index) => (
          <li key={index}>
            <RecordValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object" && value !== null) {
    return (
      <DescriptionList>
        {Object.entries(value).map(([field, item]) => (
          <DescriptionListItem key={field} label={readableName(field)}>
            <RecordValue value={item} />
          </DescriptionListItem>
        ))}
      </DescriptionList>
    );
  }
  return (
    <span className={styles.value}>
      {typeof value === "string" ? value : (JSON.stringify(value) ?? "—")}
    </span>
  );
};
