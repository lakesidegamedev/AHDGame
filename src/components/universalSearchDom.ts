/**
 * Marker for the portaled UniversalSearch results panel. Navbar outside-click
 * handlers must treat clicks inside this panel as inside the search popover,
 * otherwise a mousedown on a result closes (or unmounts) the search before the
 * click lands on the result button.
 */
export const UNIVERSAL_SEARCH_DROPDOWN_ATTR = "data-universal-search-dropdown";
export const UNIVERSAL_SEARCH_DROPDOWN_SELECTOR = `[${UNIVERSAL_SEARCH_DROPDOWN_ATTR}]`;
