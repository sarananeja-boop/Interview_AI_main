"use client";

import React, { useMemo } from "react";

interface ActivityCalendarProps {
  data: Record<string, number>; // e.g. { "2026-08-01": 2 }
  weeks?: number; // How many weeks to show, default 24
}

export default function ActivityCalendar({ data, weeks = 24 }: ActivityCalendarProps) {
  // Generate the date grid
  const { grid, monthLabels } = useMemo(() => {
    const today = new Date();
    const days = weeks * 7;
    
    // Find the date of the most recent Saturday (end of week)
    const endDate = new Date();
    const dayOfWeek = endDate.getDay(); // 0 = Sun, 6 = Sat
    const daysToAdd = 6 - dayOfWeek;
    endDate.setDate(endDate.getDate() + daysToAdd);
    endDate.setHours(0, 0, 0, 0);

    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - days + 1);

    const newGrid: { date: string; count: number; month: number }[][] = [];
    const newMonthLabels: { label: string; colIndex: number }[] = [];
    let currentMonth = -1;

    for (let i = 0; i < weeks; i++) {
      const col: { date: string; count: number; month: number }[] = [];
      for (let j = 0; j < 7; j++) {
        const d = new Date(startDate);
        d.setDate(d.getDate() + (i * 7) + j);
        
        // Use local format "YYYY-MM-DD"
        const year = d.getFullYear();
        const monthNum = String(d.getMonth() + 1).padStart(2, '0');
        const dayNum = String(d.getDate()).padStart(2, '0');
        const dateStr = `${year}-${monthNum}-${dayNum}`;
        const month = d.getMonth();
        
        col.push({
          date: dateStr,
          count: data[dateStr] || 0,
          month: month
        });

        if (j === 0 && month !== currentMonth) {
          const isFirstCol = i === 0;
          if (isFirstCol && d.getDate() > 15) {
            // If the calendar starts late in the month, skip labeling it to prevent overlap with the next month
            currentMonth = month;
          } else {
            newMonthLabels.push({
              label: d.toLocaleString('default', { month: 'short' }),
              colIndex: i
            });
            currentMonth = month;
          }
        }
      }
      newGrid.push(col);
    }

    return { grid: newGrid, monthLabels: newMonthLabels };
  }, [data, weeks]);

  // Color scale mapping
  const getColor = (count: number) => {
    if (count === 0) return "var(--surface-variant)";
    if (count === 1) return "rgba(34, 197, 94, 0.4)";
    if (count === 2) return "rgba(34, 197, 94, 0.7)";
    return "var(--primary-fixed, #22c55e)";
  };

  const getTooltipText = (count: number, dateStr: string) => {
    // Treat date string as local by appending time
    const dateObj = new Date(`${dateStr}T00:00:00`);
    const formatted = dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    if (count === 0) return `No interviews on ${formatted}`;
    return `${count} interview${count > 1 ? 's' : ''} on ${formatted}`;
  };

  return (
    <div className="activity-calendar-container">
      <div className="calendar-header">
        <div style={{ width: "30px" }}></div>
        <div className="month-labels">
          {monthLabels.map((m, i) => (
            <div 
              key={i} 
              className="month-label"
              style={{ left: `calc(${m.colIndex} * (14px + 4px))` }}
            >
              {m.label}
            </div>
          ))}
        </div>
      </div>
      
      <div className="calendar-body">
        <div className="day-labels">
          <span>Sun</span>
          <span></span>
          <span>Tue</span>
          <span></span>
          <span>Thu</span>
          <span></span>
          <span>Sat</span>
        </div>
        
        <div className="calendar-grid">
          {grid.map((col, colIndex) => (
            <div key={colIndex} className="calendar-col">
              {col.map((cell, rowIndex) => {
                const cellDate = new Date(`${cell.date}T00:00:00`);
                const today = new Date();
                today.setHours(0,0,0,0);
                const isFuture = cellDate > today;
                
                return (
                  <div
                    key={cell.date}
                    className="calendar-cell"
                    style={{ 
                      backgroundColor: isFuture ? "transparent" : getColor(cell.count),
                      border: isFuture ? "1px solid transparent" : "1px solid rgba(255,255,255,0.02)"
                    }}
                    title={isFuture ? undefined : getTooltipText(cell.count, cell.date)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="calendar-footer">
        <div className="footer-legend">
          <span>Less</span>
          <div className="legend-cell" style={{ backgroundColor: getColor(0) }}></div>
          <div className="legend-cell" style={{ backgroundColor: getColor(1) }}></div>
          <div className="legend-cell" style={{ backgroundColor: getColor(2) }}></div>
          <div className="legend-cell" style={{ backgroundColor: getColor(3) }}></div>
          <span>More</span>
        </div>
      </div>

      <style jsx>{`
        .activity-calendar-container {
          display: flex;
          flex-direction: column;
          width: 100%;
          overflow-x: auto;
          scrollbar-width: none;
        }
        .activity-calendar-container::-webkit-scrollbar {
          display: none;
        }
        
        .calendar-header {
          display: flex;
          margin-bottom: 0.5rem;
          position: relative;
          height: 1rem;
        }
        
        .month-labels {
          position: relative;
          flex: 1;
        }
        
        .month-label {
          position: absolute;
          font-size: 0.75rem;
          color: var(--on-surface-variant);
          font-weight: 500;
        }
        
        .calendar-body {
          display: flex;
          gap: 0.5rem;
        }
        
        .day-labels {
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          font-size: 0.7rem;
          color: var(--on-surface-variant);
          padding-top: 0.2rem;
          padding-bottom: 0.2rem;
          font-weight: 500;
        }
        
        .day-labels span {
          height: 14px;
          line-height: 14px;
        }
        
        .calendar-grid {
          display: flex;
          gap: 4px;
        }
        
        .calendar-col {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        
        .calendar-cell {
          width: 14px;
          height: 14px;
          border-radius: 3px;
          transition: transform 0.1s;
        }
        
        .calendar-cell:hover {
          transform: scale(1.15);
          z-index: 10;
        }
        
        .calendar-footer {
          display: flex;
          justify-content: flex-end;
          margin-top: 1rem;
        }
        
        .footer-legend {
          display: flex;
          align-items: center;
          gap: 0.25rem;
          font-size: 0.75rem;
          color: var(--on-surface-variant);
        }
        
        .legend-cell {
          width: 14px;
          height: 14px;
          border-radius: 3px;
        }
      `}</style>
    </div>
  );
}
