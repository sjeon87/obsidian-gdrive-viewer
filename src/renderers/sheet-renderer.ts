import { Notice, setIcon } from "obsidian";
import type { ParsedWorkbook, SpreadsheetCell } from "../types.ts";
import { indexToColLetters, sheetToMarkdownTable } from "../parsers/xlsx-parser.ts";

export interface SheetRendererOptions {
  initialGid?: string;
  initialSheetName?: string;
  rowBatchSize: number;
}

export class SheetRenderer {
  private container: HTMLElement;
  private workbook: ParsedWorkbook;
  private rowBatchSize: number;
  private activeSheetIndex = 0;
  private filterQuery = "";
  private renderedRowLimit: number;

  private gridContainerEl: HTMLElement | null = null;
  private formulaRefEl: HTMLElement | null = null;
  private formulaValueEl: HTMLElement | null = null;
  private statsLabelEl: HTMLElement | null = null;
  private tabButtons: HTMLButtonElement[] = [];

  constructor(
    container: HTMLElement,
    workbook: ParsedWorkbook,
    options: SheetRendererOptions,
  ) {
    this.container = container;
    this.workbook = workbook;
    this.rowBatchSize = Math.max(50, options.rowBatchSize || 500);
    this.renderedRowLimit = this.rowBatchSize;
    this.activeSheetIndex = this.resolveInitialSheetIndex(
      options.initialGid,
      options.initialSheetName,
    );
  }

  private resolveInitialSheetIndex(gid?: string, sheetName?: string): number {
    const sheets = this.workbook.sheets;
    if (sheets.length === 0) return 0;

    if (sheetName) {
      const lower = sheetName.trim().toLowerCase();
      const idx = sheets.findIndex((s) => s.name.toLowerCase() === lower);
      if (idx >= 0) return idx;
    }

    if (gid) {
      const idx = sheets.findIndex((s) => s.sheetId === gid);
      if (idx >= 0) return idx;
    }

    return 0;
  }

  render(): void {
    this.container.empty();
    this.container.addClass("gdrive-sheet-viewer");

    if (this.workbook.sheets.length === 0) {
      this.container.createDiv({
        cls: "gdrive-empty-state",
        text: "This spreadsheet has no sheets.",
      });
      return;
    }

    // Sub-toolbar: filter input + row stats + copy Markdown
    const subbar = this.container.createDiv({ cls: "gdrive-subbar" });

    const searchWrap = subbar.createDiv({ cls: "gdrive-sheet-search" });
    const searchIcon = searchWrap.createSpan({ cls: "gdrive-btn-icon" });
    setIcon(searchIcon, "search");
    const searchInput = searchWrap.createEl("input", {
      cls: "gdrive-sheet-search-input",
      attr: {
        type: "search",
        placeholder: "Filter rows...",
      },
    });
    searchInput.addEventListener("input", () => {
      this.filterQuery = searchInput.value.trim().toLowerCase();
      this.renderedRowLimit = this.rowBatchSize;
      this.renderActiveSheetGrid();
    });

    this.statsLabelEl = subbar.createSpan({ cls: "gdrive-sheet-stats" });

    subbar.createDiv({ cls: "gdrive-spacer" });

    const copyMdBtn = subbar.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Copy active sheet as Markdown table" },
    });
    const copyIcon = copyMdBtn.createSpan({ cls: "gdrive-btn-icon" });
    setIcon(copyIcon, "table");
    copyMdBtn.createSpan({ text: "Copy MD" });
    copyMdBtn.addEventListener("click", () => {
      void this.copyActiveSheetAsMarkdown();
    });

    // Excel-style Formula / Selected Cell bar
    const formulaBar = this.container.createDiv({ cls: "gdrive-formula-bar" });
    this.formulaRefEl = formulaBar.createSpan({
      cls: "gdrive-formula-ref",
      text: "A1",
    });
    formulaBar.createSpan({ cls: "gdrive-formula-fx", text: "fx" });
    this.formulaValueEl = formulaBar.createSpan({
      cls: "gdrive-formula-value",
      text: "Tap any cell to inspect its value or formula",
    });

    // Scrollable grid host
    this.gridContainerEl = this.container.createDiv({ cls: "gdrive-sheet-grid-wrap" });

    // Multi-sheet tab strip (bottom Excel/Sheets style)
    if (this.workbook.sheets.length > 1) {
      const tabBar = this.container.createDiv({ cls: "gdrive-sheet-tabs" });
      this.tabButtons = [];
      this.workbook.sheets.forEach((sheet, idx) => {
        const btn = tabBar.createEl("button", {
          cls: "gdrive-sheet-tab",
          text: sheet.name,
          attr: { type: "button" },
        });
        btn.addEventListener("click", () => {
          if (this.activeSheetIndex === idx) return;
          this.activeSheetIndex = idx;
          this.renderedRowLimit = this.rowBatchSize;
          this.updateTabHighlight();
          this.renderActiveSheetGrid();
        });
        this.tabButtons.push(btn);
      });
      this.updateTabHighlight();
    }

    this.renderActiveSheetGrid();
  }

  private updateTabHighlight(): void {
    this.tabButtons.forEach((btn, idx) => {
      btn.toggleClass("is-active", idx === this.activeSheetIndex);
    });
  }

  private renderActiveSheetGrid(): void {
    const host = this.gridContainerEl;
    if (!host) return;
    host.empty();

    const sheet = this.workbook.sheets[this.activeSheetIndex];
    if (!sheet || sheet.rows.length === 0 || sheet.colCount === 0) {
      host.createDiv({ cls: "gdrive-empty-state", text: "Empty sheet" });
      if (this.statsLabelEl) this.statsLabelEl.textContent = "0 rows";
      return;
    }

    const headerRowsCount = Math.max(sheet.frozenRows, 0);
    const matchingRowIndices: number[] = [];

    for (let r = 0; r < sheet.rows.length; r++) {
      if (!this.filterQuery || r < headerRowsCount) {
        matchingRowIndices.push(r);
        continue;
      }
      const matches = sheet.rows[r].some((cell) =>
        cell.value.toLowerCase().includes(this.filterQuery) ||
        (cell.formula ? cell.formula.toLowerCase().includes(this.filterQuery) : false),
      );
      if (matches) {
        matchingRowIndices.push(r);
      }
    }

    if (this.statsLabelEl) {
      this.statsLabelEl.textContent = this.filterQuery
        ? `${matchingRowIndices.length} / ${sheet.rows.length} rows`
        : `${sheet.rows.length} × ${sheet.colCount}`;
    }

    const visibleIndices = matchingRowIndices.slice(0, this.renderedRowLimit);
    const table = host.createEl("table", { cls: "gdrive-sheet-table" });

    // Column header row (corner + A, B, C...)
    const thead = table.createEl("thead");
    const colHeaderRow = thead.createEl("tr");
    colHeaderRow.createEl("th", { cls: "gdrive-sheet-corner", text: "" });
    for (let c = 0; c < sheet.colCount; c++) {
      const th = colHeaderRow.createEl("th", {
        cls: "gdrive-sheet-col-header",
        text: indexToColLetters(c),
      });
      const widthPx = sheet.colWidths[c];
      if (widthPx > 0) {
        th.setCssProps({ "--gdrive-col-min-width": `${widthPx}px` });
      }
    }

    const tbody = table.createEl("tbody");
    const hasFilter = this.filterQuery.length > 0;

    for (const r of visibleIndices) {
      const rowCells = sheet.rows[r];
      const tr = tbody.createEl("tr");
      if (r < sheet.frozenRows) {
        tr.addClass("gdrive-sheet-frozen-row");
      }

      tr.createEl("th", {
        cls: "gdrive-sheet-row-header",
        text: String(r + 1),
      });

      for (let c = 0; c < sheet.colCount; c++) {
        const cell: SpreadsheetCell = rowCells[c] ?? { value: "" };
        // When filtering rows, rowSpan merges can span hidden rows, so only apply rowSpan when unfiltered
        if (!hasFilter && cell.mergedHidden) {
          continue;
        }

        const td = tr.createEl("td", { cls: "gdrive-sheet-cell" });
        if (!hasFilter) {
          if (cell.colSpan && cell.colSpan > 1) td.colSpan = cell.colSpan;
          if (cell.rowSpan && cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
        }
        if (cell.bold) td.addClass("is-bold");
        if (cell.italic) td.addClass("is-italic");
        if (cell.isNumeric && !cell.align) td.addClass("is-numeric");
        const cellProps: Record<string, string> = {};
        if (cell.align) cellProps["--gdrive-cell-align"] = cell.align;
        if (cell.bgColor) {
          cellProps["--gdrive-cell-bg"] = cell.bgColor;
          td.addClass("has-custom-bg");
        }
        if (Object.keys(cellProps).length > 0) {
          td.setCssProps(cellProps);
        }
        if (cell.formula) {
          td.addClass("has-formula");
          td.setAttr("title", `=${cell.formula}`);
        }

        if (cell.hyperlink) {
          td.createEl("a", {
            text: cell.value || cell.hyperlink,
            attr: {
              href: cell.hyperlink,
              target: "_blank",
              rel: "noopener noreferrer",
            },
          });
        } else {
          td.textContent = cell.value;
        }

        td.addEventListener("click", () => {
          this.selectCell(r, c, cell, td);
        });
      }
    }

    // Load more pagination bar for large spreadsheets (mobile performance)
    const remaining = matchingRowIndices.length - visibleIndices.length;
    if (remaining > 0) {
      const moreBar = host.createDiv({ cls: "gdrive-sheet-more" });
      moreBar.createSpan({
        text: `Showing ${visibleIndices.length} of ${matchingRowIndices.length} rows`,
      });

      const nextBatch = Math.min(remaining, this.rowBatchSize);
      const loadMoreBtn = moreBar.createEl("button", {
        cls: "gdrive-btn gdrive-btn-sm",
        text: `Load +${nextBatch} rows`,
        attr: { type: "button" },
      });
      loadMoreBtn.addEventListener("click", () => {
        this.renderedRowLimit += this.rowBatchSize;
        this.renderActiveSheetGrid();
      });

      if (remaining <= 5000) {
        const showAllBtn = moreBar.createEl("button", {
          cls: "gdrive-btn gdrive-btn-sm",
          text: `Show all (${matchingRowIndices.length})`,
          attr: { type: "button" },
        });
        showAllBtn.addEventListener("click", () => {
          this.renderedRowLimit = matchingRowIndices.length;
          this.renderActiveSheetGrid();
        });
      }
    }
  }

  private selectedTdEl: HTMLElement | null = null;

  private selectCell(
    rowIdx: number,
    colIdx: number,
    cell: SpreadsheetCell,
    tdEl: HTMLElement,
  ): void {
    if (this.selectedTdEl) {
      this.selectedTdEl.removeClass("is-selected");
    }
    tdEl.addClass("is-selected");
    this.selectedTdEl = tdEl;

    const ref = `${indexToColLetters(colIdx)}${rowIdx + 1}`;
    if (this.formulaRefEl) {
      this.formulaRefEl.textContent = ref;
    }
    if (this.formulaValueEl) {
      if (cell.formula) {
        this.formulaValueEl.textContent = `=${cell.formula}   →   ${cell.value}`;
      } else {
        this.formulaValueEl.textContent = cell.value || "(empty)";
      }
    }
  }

  private async copyActiveSheetAsMarkdown(): Promise<void> {
    const sheet = this.workbook.sheets[this.activeSheetIndex];
    if (!sheet) return;
    const md = sheetToMarkdownTable(sheet, 300);
    try {
      await navigator.clipboard.writeText(md);
      new Notice(`Copied "${sheet.name}" as Markdown table`);
    } catch {
      new Notice("Failed to copy to clipboard");
    }
  }

  dispose(): void {
    this.gridContainerEl = null;
    this.selectedTdEl = null;
    this.tabButtons = [];
  }
}
