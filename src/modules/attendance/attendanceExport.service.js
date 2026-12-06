
const ExcelJS = require("exceljs");

async function generateAttendanceExcel(rows) {
  const workbook = new ExcelJS.Workbook();

  const worksheet = workbook.addWorksheet(
    "Attendance Summary"
  );

  worksheet.columns = [
    { header: "S.No.", key: "serialNo", width: 10 },
    { header: "Employee ID", key: "employeeId", width: 18 },
    { header: "Employee Name", key: "employeeName", width: 28 },
    { header: "Total Days", key: "totalDays", width: 14 },
    { header: "Present", key: "present", width: 14 },
    { header: "Absent", key: "absent", width: 14 },
    { header: "Total Leave Days", key: "totalLeaveDays", width: 18 },
    { header: "CL", key: "cl", width: 12 },
    { header: "SL", key: "sl", width: 12 },
    { header: "Comp Off", key: "compOff", width: 14 },
    { header: "LOP", key: "lop", width: 12 },
  ];

  rows.forEach((row, index) => {
    worksheet.addRow({
      serialNo: index + 1,
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      totalDays: row.totalDays,
      present: row.present,
      absent: row.absent,
      totalLeaveDays: row.totalLeaveDays,
      cl: row.cl,
      sl: row.sl,
      compOff: row.compOff,
      lop: row.lop,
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
  };

  worksheet.views = [
    { state: "frozen", ySplit: 1 },
  ];

  worksheet.autoFilter = {
    from: "A1",
    to: "K1",
  };

  return workbook.xlsx.writeBuffer();
}

module.exports = {
  generateAttendanceExcel,
};
