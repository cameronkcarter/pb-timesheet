// Picking a project (Projects and Setup tabs): a search box over every
// project, your projects as chips, and "All projects" listing the rest.
// The page shows the picked project's details under it.
//   root     — element to fill (inside the page's project card)
//   getData  — () => ({ projects, mine, selectedId, groups, more })
//              groups (optional): [{ label, list, cls }] — chips in labeled
//              sections instead of one "mine" row (Timesheet: Projects, Pursuits);
//              a group with more: [...] and moreLabel gets its own dropdown chip
//              more (optional): the list under the dropdown chip instead of
//              every project (Pursuits: the closed ones)
//              archived (optional): archived projects, found by search and
//              listed under "Show archived" at the end of the dropdown
//   onPick   — (projectId) => void
//   action   — optional HTML for a button beside the search (e.g. + New Project)
//   label    — heading over the chips (default "Your Projects")
//   moreLabel, placeholder, noun — wording for other pages (Pursuits)
import { esc, projectColor, markClass, projectShortName } from "./util.js";

// A client project an admin archived (project.closed): kept with all its
// hours, expenses and invoices, but out of the everyday lists.
export const isArchived = (p) => !!(p && p.closed && !p.internal);

const SEARCH_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

export function createProjectPicker({
  root, getData, onPick, action = "", label = "Your Projects",
  moreLabel = "All projects", placeholder = "Find a project by name, client or number", noun = "projects",
}) {
  root.classList.add("project-picker");
  root.innerHTML = `
    <div class="picker-top">
      <label class="project-search">${SEARCH_ICON}
        <input type="search" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" autocomplete="off" />
      </label>
      ${action}
    </div>
    <div class="picker-results" hidden></div>
    <div class="chip-label">${label}</div>
    <div class="project-chips"></div>
    <div class="other-projects" hidden></div>`;
  const search = root.querySelector(".project-search input");
  const results = root.querySelector(".picker-results");
  const chips = root.querySelector(".project-chips");
  const others = root.querySelector(".other-projects");
  let othersOpen = false;
  let openGroup = -1; // grouped: which group's dropdown is open
  let archivedOpen = false;

  const dot = (p) => `<i aria-hidden="true" class="${markClass(p.id)}" style="--c:${projectColor(p.id)};"></i>`;

  function matches(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const { projects, archived = [] } = getData();
    return [...projects, ...archived]
      .filter((p) => [p.name, p.client, p.shortName, p.projectNumber].some((v) => String(v || "").toLowerCase().includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 12);
  }

  function renderResults() {
    const list = matches(search.value);
    results.hidden = !search.value.trim();
    results.innerHTML = list.length
      ? list.map((p, i) => `<button type="button" class="picker-result ${i === 0 ? "first" : ""}" data-project-card="${p.id}">
          ${dot(p)}<span class="picker-result-name">${esc(p.name)}</span>
          <span class="picker-result-meta">${esc([p.client, p.projectNumber, isArchived(p) ? "Archived" : ""].filter(Boolean).join(" · "))}</span></button>`).join("")
      : `<div class="picker-none">No ${esc(noun)} match.</div>`;
  }

  function render() {
    const { projects, mine, selectedId, groups, more, archived = [] } = getData();
    const mineIds = new Set(mine.map((p) => p.id));
    const rest = projects.filter((p) => !mineIds.has(p.id)).sort((x, y) => x.name.localeCompare(y.name));
    const dropdown = more || projects;
    const selected = [...projects, ...archived].find((p) => p.id === selectedId);
    const chip = (p) => `<button type="button" class="project-chip ${markClass(p.id)} ${p.id === selectedId ? "on" : ""}" data-project-card="${p.id}"
      style="--c:${projectColor(p.id)};" title="${esc(p.name)}"><i aria-hidden="true"></i>${esc(projectShortName(p))}</button>`;
    root.classList.toggle("grouped", !!groups);
    const item = (p, cls = "") => `<button type="button" class="other-project ${cls} ${markClass(p.id)} ${p.id === selectedId ? "on" : ""}" data-project-card="${p.id}"
        style="--c:${projectColor(p.id)};"><i aria-hidden="true"></i>${esc(p.name)}</button>`;
    if (groups) {
      chips.innerHTML = groups.map((g, gi) => {
        const extra = g.more || [];
        if (!g.list.length && !extra.length) return "";
        const open = openGroup === gi;
        // A group with no chips (Pursuits): the dropdown names the one picked.
        const picked = !g.list.length && extra.find((p) => p.id === selectedId);
        const moreChip = extra.length ? `<button type="button" class="project-chip project-chip-more ${picked ? `on ${markClass(picked.id)}` : ""}" data-action="all-projects" data-group="${gi}" aria-expanded="${open}"${picked ? ` style="--c:${projectColor(picked.id)};"` : ""}>
            ${picked ? `<i aria-hidden="true"></i>${esc(projectShortName(picked))}` : `${esc(g.moreLabel || moreLabel)} (${extra.length})`} <span class="chev ${open ? "up" : ""}" aria-hidden="true">&#9662;</span></button>` : "";
        const list = open ? `<div class="other-projects group-others">${[...extra].sort((x, y) => x.name.localeCompare(y.name)).map((p) => item(p)).join("")}</div>` : "";
        return `<div class="chip-group ${g.cls || ""}">
        <div class="chip-label">${esc(g.label)}</div><div class="chip-group-row">${g.list.map(chip).join("")}${moreChip}</div>${list}</div>`;
      }).join("");
      others.hidden = true;
      return;
    }
    chips.innerHTML = [...mine, ...(selected && !mineIds.has(selected.id) ? [selected] : [])].map(chip).join("")
      + ((more ? more.length : rest.length) || archived.length ? `<button type="button" class="project-chip project-chip-more" data-action="all-projects" aria-expanded="${othersOpen}">
          ${esc(moreLabel)} (${dropdown.length}) <span class="chev ${othersOpen ? "up" : ""}" aria-hidden="true">&#9662;</span></button>` : "");
    others.hidden = !othersOpen;
    const byName = (x, y) => x.name.localeCompare(y.name);
    others.innerHTML = [...dropdown].sort(byName).map((p) => item(p)).join("")
      + (archived.length ? `<button type="button" class="link-btn other-archived-toggle" data-action="show-archived" aria-expanded="${archivedOpen}">${archivedOpen ? "Hide" : "Show"} archived (${archived.length})</button>`
        + (archivedOpen ? [...archived].sort(byName).map((p) => item(p, "archived")).join("") : "") : "");
  }

  function pick(id) {
    othersOpen = false;
    openGroup = -1;
    search.value = "";
    renderResults();
    onPick(id);
    render();
  }

  root.addEventListener("click", (e) => {
    if (e.target.closest('[data-action="show-archived"]')) {
      archivedOpen = !archivedOpen;
      render();
      return;
    }
    const moreBtn = e.target.closest('[data-action="all-projects"]');
    if (moreBtn) {
      if (moreBtn.dataset.group != null) { const gi = Number(moreBtn.dataset.group); openGroup = openGroup === gi ? -1 : gi; }
      else othersOpen = !othersOpen;
      render();
      return;
    }
    const btn = e.target.closest("[data-project-card]");
    if (btn) pick(btn.dataset.projectCard);
  });
  search.addEventListener("input", renderResults);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const first = matches(search.value)[0];
      if (first) pick(first.id);
    }
    if (e.key === "Escape") { search.value = ""; renderResults(); }
  });

  return { render };
}
