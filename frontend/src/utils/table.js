// "4" -> "Table 4", but a named table such as "Patio 1" or "Bar" is shown as is.
export const tableLabel = (table) => (/^\d+$/.test(String(table)) ? `Table ${table}` : String(table));
