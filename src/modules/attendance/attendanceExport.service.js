const ExcelJS = require("exceljs");

//Tesing
async function generateAttendanceExcel(rows) {
  const workbook = new ExcelJS.Workbook();

  const worksheet = workbook.addWorksheet("Attendance Summary");

  console.log("NEW 8-COLUMN EXCEL EXPORT IS RUNNING");

  worksheet.columns = [
    { header: "EMPLOYEE ID", key: "employeeId", width: 18 },
    { header: "EMPLOYEE NAME", key: "employeeName", width: 28 },
    { header: "TOTAL WORKING DAYS", key: "totalWorkingDays", width: 22 },
    { header: "PRESENT", key: "present", width: 14 },
    { header: "TOTAL LEAVE DAYS", key: "totalLeaveDays", width: 20 },
    { header: "CASUAL LEAVE (CL)", key: "cl", width: 20 },
    { header: "SICK LEAVE (SL)", key: "sl", width: 18 },
    { header: "LOSS OF PAY (LP)", key: "lop", width: 18 },
  ];

  rows.forEach((row) => {
    worksheet.addRow({
      employeeId: row.employeeId || "",
      employeeName: row.employeeName || "",
      totalWorkingDays: row.totalWorkingDays ?? 0,
      present: row.present ?? 0,
      totalLeaveDays: row.totalLeaveDays ?? 0,
      cl: row.cl ?? 0,
      sl: row.sl ?? 0,
      lop: row.lop ?? 0,
    });
  });

  const header = worksheet.getRow(1);

  header.font = {
    bold: true,
    color: { argb: "FFFFFFFF" },
  };

  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF025B82" },
  };

  header.alignment = {
    horizontal: "center",
    vertical: "middle",
    wrapText: true,
  };

  header.height = 30;

  worksheet.eachRow((row, rowNumber) => {
    row.alignment = {
      vertical: "middle",
      horizontal: rowNumber === 1 ? "center" : "left",
    };

    if (rowNumber > 1) {
      row.getCell(3).alignment = { horizontal: "center" };
      row.getCell(4).alignment = { horizontal: "center" };
      row.getCell(5).alignment = { horizontal: "center" };
      row.getCell(6).alignment = { horizontal: "center" };
      row.getCell(7).alignment = { horizontal: "center" };
      row.getCell(8).alignment = { horizontal: "center" };
    }
  });

  worksheet.views = [{ state: "frozen", ySplit: 1 }];

  worksheet.autoFilter = {
    from: "A1",
    to: "H1",
  };

  return workbook.xlsx.writeBuffer();
}

module.exports = {
  generateAttendanceExcel,
};
