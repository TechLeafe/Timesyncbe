const Attendance = require("./attendance.model");
const Employee = require("../employees/employee.model");
const LeaveApply = require("../leaveApply/leaveApply.model");
const Holiday = require("../holidays/holiday.model");

const MONTHLY_PERMISSION_LIMIT_HOURS = 4;

// Get today's date in India
const getToday = (now = new Date()) => {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  return formatter.format(now);
};

const hasDailyFinalizationWindowOpened = (day, now = new Date()) => {
  const today = getToday(now);
  if (day > today) return false;
  if (day < today) return true;

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type) =>
    Number(parts.find((part) => part.type === type)?.value || 0);

  return value("hour") >= 22;
};

const getDayBounds = (day) => ({
  start: new Date(`${day}T00:00:00.000+05:30`),
  end: new Date(`${day}T23:59:59.999+05:30`),
});

const getTotalWorkingSeconds = (attendance, asOf) => {
  const dayBounds = getDayBounds(attendance.day);
  const asOfTime = asOf.getTime();
  const dayStart = dayBounds.start.getTime();
  const dayEnd = Math.min(dayBounds.end.getTime(), asOfTime);
  const sessions = attendance.sessions?.length
    ? attendance.sessions
    : attendance.checkInTime
      ? [
          {
            checkInTime: attendance.checkInTime,
            checkOutTime: attendance.checkOutTime,
          },
        ]
      : [];

  const intervals = sessions
    .map((session) => {
      const checkIn = new Date(session.checkInTime).getTime();
      const checkOut = session.checkOutTime
        ? new Date(session.checkOutTime).getTime()
        : asOfTime;
      const start = Math.max(checkIn, dayStart);
      const end = Math.min(checkOut, asOfTime, dayEnd);

      return { start, end };
    })
    .filter(
      (interval) =>
        Number.isFinite(interval.start) &&
        Number.isFinite(interval.end) &&
        interval.end > interval.start,
    )
    .sort((left, right) => left.start - right.start);

  let totalSeconds = 0;
  let currentInterval = null;

  for (const interval of intervals) {
    if (!currentInterval) {
      currentInterval = { ...interval };
      continue;
    }

    if (interval.start <= currentInterval.end) {
      currentInterval.end = Math.max(currentInterval.end, interval.end);
      continue;
    }

    totalSeconds += calculateWorkingSeconds(
      currentInterval.start,
      currentInterval.end,
    );
    currentInterval = { ...interval };
  }

  if (currentInterval) {
    totalSeconds += calculateWorkingSeconds(
      currentInterval.start,
      currentInterval.end,
    );
  }

  return totalSeconds;
};

const getUtcDateBounds = (day) => {
  const start = new Date(`${day}T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
};

const getUtcMonthBounds = (day) => {
  const [year, month] = day.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return { start, end };
};

const getMinutesInIndia = (date) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type) =>
    Number(parts.find((part) => part.type === type)?.value || 0);

  return value("hour") * 60 + value("minute");
};

const mergeIntervals = (intervals) =>
  intervals
    .filter((interval) => interval.end > interval.start)
    .sort((left, right) => left.start - right.start)
    .reduce((merged, interval) => {
      const last = merged[merged.length - 1];
      if (!last || interval.start > last.end) {
        merged.push({ ...interval });
      } else {
        last.end = Math.max(last.end, interval.end);
      }
      return merged;
    }, []);

const getUnworkedSeconds = (requestedIntervals, actualIntervals) => {
  let eligibleSeconds = 0;
  for (const requested of requestedIntervals) {
    let remainingStart = requested.start;
    for (const actual of actualIntervals) {
      if (actual.end <= remainingStart) continue;
      if (actual.start >= requested.end) break;
      eligibleSeconds += Math.max(
        0,
        Math.floor(
          (Math.min(actual.start, requested.end) - remainingStart) / 1000,
        ),
      );
      remainingStart = Math.max(remainingStart, actual.end);
      if (remainingStart >= requested.end) break;
    }
    if (remainingStart < requested.end) {
      eligibleSeconds += Math.floor((requested.end - remainingStart) / 1000);
    }
  }
  return eligibleSeconds;
};

const getPermissionInterval = (permission, day) => {
  if (!permission.fromTime || !permission.toTime) return null;
  const start = new Date(`${day}T${permission.fromTime}:00+05:30`).getTime();
  const end = new Date(`${day}T${permission.toTime}:00+05:30`).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return null;
  }
  return { start, end };
};

const getPermissionCreditInfo = (
  attendance,
  permissions,
  asOf = new Date(),
) => {
  const approvedPermissions = permissions.filter(
    (permission) => permission.status === "Approved",
  );
  const dayBounds = getDayBounds(attendance.day);
  const shiftStart = new Date(`${attendance.day}T09:00:00+05:30`).getTime();
  const shiftEnd = new Date(`${attendance.day}T18:00:00+05:30`).getTime();
  const actualIntervals = mergeIntervals(
    (attendance.sessions?.length
      ? attendance.sessions
      : attendance.checkInTime
        ? [
            {
              checkInTime: attendance.checkInTime,
              checkOutTime: attendance.checkOutTime,
            },
          ]
        : []
    ).map((session) => ({
      start: Math.max(
        new Date(session.checkInTime).getTime(),
        dayBounds.start.getTime(),
        shiftStart,
      ),
      end: Math.min(
        session.checkOutTime
          ? new Date(session.checkOutTime).getTime()
          : asOf.getTime(),
        dayBounds.end.getTime(),
        shiftEnd,
        asOf.getTime(),
      ),
    })),
  );
  const requestedIntervals = mergeIntervals(
    approvedPermissions
      .map((permission) => getPermissionInterval(permission, attendance.day))
      .filter(Boolean)
      .map((interval) => ({
        start: Math.max(interval.start, shiftStart),
        end: Math.min(interval.end, shiftEnd, asOf.getTime()),
      })),
  );

  const eligibleSeconds = getUnworkedSeconds(
    requestedIntervals,
    actualIntervals,
  );
  const lateStart = new Date(`${attendance.day}T10:00:00+05:30`).getTime();
  const checkIn = attendance.checkInTime
    ? new Date(attendance.checkInTime).getTime()
    : lateStart;
  const lateMinutes = Math.max(0, (checkIn - lateStart) / 60000);
  const eligibleLateSeconds = getUnworkedSeconds(
    requestedIntervals
      .map((interval) => ({
        start: Math.max(interval.start, lateStart),
        end: Math.min(interval.end, checkIn),
      }))
      .filter((interval) => interval.end > interval.start),
    actualIntervals,
  );

  const requestedPermissionHours = permissions.reduce(
    (total, permission) => total + (Number(permission.totalHours) || 0),
    0,
  );
  const approvedPermissionRequestedHours = approvedPermissions.reduce(
    (total, permission) => total + (Number(permission.totalHours) || 0),
    0,
  );
  // Once HR approves a permission request, credit its full requested duration
  // toward attendance. The eligible interval can be shorter when it overlaps
  // a recorded work session, but approval still grants the requested time.
  const approvedPermissionHours = approvedPermissionRequestedHours;
  const statuses = [...new Set(permissions.map(({ status }) => status))];

  return {
    requestedPermissionHours,
    approvedPermissionRequestedHours,
    approvedPermissionHours,
    lateArrivalUncoveredMinutes: Math.max(
      0,
      lateMinutes - eligibleLateSeconds / 60,
    ),
    permissionStatus: statuses.length > 1 ? "Mixed" : statuses[0] || null,
    permissionStatuses: statuses,
    permissionRequests: permissions.map((permission) => ({
      totalHours: Number(permission.totalHours) || 0,
      fromTime: permission.fromTime,
      toTime: permission.toTime,
      status: permission.status,
    })),
  };
};

const getSuggestedAttendanceStatus = (
  attendance,
  asOf,
  approvedPermissionHours = 0,
  lateArrivalUncoveredMinutes,
) => {
  if (!attendance.checkInTime || !attendance.checkOutTime) {
    return "Absent";
  }

  const lateMinutes = Math.max(
    0,
    getMinutesInIndia(new Date(attendance.checkInTime)) - 10 * 60,
  );

  const uncoveredLateMinutes =
    lateArrivalUncoveredMinutes === undefined
      ? Math.max(
          0,
          lateMinutes - Math.max(0, Number(approvedPermissionHours) || 0) * 60,
        )
      : Math.max(0, Number(lateArrivalUncoveredMinutes) || 0);

  const workingSeconds = getTotalWorkingSeconds(attendance, asOf);

  const permissionSeconds =
    Math.max(0, Number(approvedPermissionHours) || 0) * 3600;

  const effectiveSeconds = workingSeconds + permissionSeconds;

  if (effectiveSeconds >= 9 * 3600) {
    return uncoveredLateMinutes > 0 ? "Late Present" : "Present";
  }

  if (workingSeconds >= 5 * 3600) {
    return "Half-Day Present";
  }

  if (uncoveredLateMinutes > 0) {
    return "Late Present";
  }

  return "Absent";
};

const finalizeAttendanceForDay = async (
  day = getToday(),
  asOf = new Date(),
) => {
  if (!hasDailyFinalizationWindowOpened(day)) {
    return day;
  }

  const date = new Date(`${day}T12:00:00.000Z`);
  const dayOfWeek = date.getUTCDay();

  const holiday = await Holiday.findOne({
    holidayDate: day,
    status: "Active",
  })
    .select("holidayType")
    .lean();

  const isWorkingDayOverride = holiday?.holidayType === "Working Day";

  if (holiday && !isWorkingDayOverride) {
    return day;
  }

  if (!isWorkingDayOverride && (dayOfWeek === 0 || dayOfWeek === 6)) {
    return day;
  }
  const { start, end } = getDayBounds(day);
  const permissionDateBounds = getUtcDateBounds(day);
  const approvedLeaves = await LeaveApply.find({
    status: "Approved",
    $or: [
      {
        fromDate: { $lte: end },
        toDate: { $gte: start },
      },
      {
        leaveType: { $in: ["PERMISSION", "Permission"] },
        fromDate: {
          $gte: permissionDateBounds.start,
          $lt: permissionDateBounds.end,
        },
      },
      {
        compOffDate: { $gte: start, $lte: end },
      },
    ],
  }).lean();
  const permissionRequestsForDay = await LeaveApply.find({
    leaveType: { $in: ["PERMISSION", "Permission"] },
    status: { $in: ["Pending", "Approved", "Rejected"] },
    fromDate: {
      $gte: permissionDateBounds.start,
      $lt: permissionDateBounds.end,
    },
  })
    .select("user_id leaveType fromTime toTime totalHours status")
    .lean();

  const leavesByUser = new Map();
  for (const leave of approvedLeaves) {
    const userLeaves = leavesByUser.get(leave.user_id) || [];
    userLeaves.push(leave);
    leavesByUser.set(leave.user_id, userLeaves);
  }
  const permissionRequestsByUser = new Map();
  for (const permission of permissionRequestsForDay) {
    const userPermissions =
      permissionRequestsByUser.get(permission.user_id) || [];
    userPermissions.push(permission);
    permissionRequestsByUser.set(permission.user_id, userPermissions);
  }

  const employees = await Employee.find({
    status: "Active",
    userType: 3,
  }).select("user_id employeeId email");
  const attendances = await Attendance.find({ day });
  const attendanceByUser = new Map(
    attendances.map((attendance) => [attendance.user_id, attendance]),
  );

  for (const employee of employees) {
    const userLeaves = leavesByUser.get(employee.user_id) || [];
    const hasFullDayLeave = userLeaves.some(
      (leave) => String(leave.leaveType).toUpperCase() !== "PERMISSION",
    );
    if (hasFullDayLeave) continue;
    const permissionRequests =
      permissionRequestsByUser.get(employee.user_id) || [];

    let attendance = attendanceByUser.get(employee.user_id);
    if (!attendance) {
      try {
        attendance = await Attendance.create({
          day,
          user_id: employee.user_id,
          employeeId: employee.employeeId,
          email: employee.email,
          checkInTime: null,
          checkOutTime: null,
          totalWorkingSeconds: 0,
          attendanceStatus: "Absent",
          approvalStatus: "Pending",
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        attendance = await Attendance.findOne({
          user_id: employee.user_id,
          day,
        });
        if (!attendance) throw error;
      }
      attendanceByUser.set(employee.user_id, attendance);
    }

    if (attendance.finalizedAt) {
      continue;
    }

    if (
      attendance.approvalStatus === "Approved" ||
      attendance.approvalStatus === "Rejected"
    ) {
      continue;
    }

    if (attendance.checkOutTime) {
      attendance.totalWorkingSeconds = getTotalWorkingSeconds(attendance, asOf);
    }

    const permissionCredit = getPermissionCreditInfo(
      attendance,
      permissionRequests,
      asOf,
    );
    const monthlyPermissionUsedHours = await getMonthlyPermissionUsedHours(
      employee.user_id,
      day,
    );
    const attendanceStatus = attendance.checkInTime
      ? getSuggestedAttendanceStatus(
          attendance,
          asOf,
          permissionCredit.approvedPermissionHours,
          permissionCredit.lateArrivalUncoveredMinutes,
        )
      : "Absent";

    const finalizedAt = new Date();
    const update = {
      totalWorkingSeconds: attendance.totalWorkingSeconds,
      requestedPermissionHours: permissionCredit.requestedPermissionHours,
      approvedPermissionRequestedHours:
        permissionCredit.approvedPermissionRequestedHours,
      approvedPermissionHours: permissionCredit.approvedPermissionHours,
      totalCreditedWorkingSeconds:
        (Number(attendance.totalWorkingSeconds) || 0) +
        permissionCredit.approvedPermissionHours * 3600,
      permissionStatus: permissionCredit.permissionStatus,
      monthlyPermissionUsedHours,
      monthlyPermissionRemainingHours: Math.max(
        0,
        MONTHLY_PERMISSION_LIMIT_HOURS - monthlyPermissionUsedHours,
      ),
      finalizedAt,
      approvalStatus: "Pending",
    };

    await Attendance.updateOne({ _id: attendance._id }, { $set: update });

    if (!attendance.attendanceStatusManuallyCorrected) {
      await Attendance.updateOne(
        {
          _id: attendance._id,
          attendanceStatusManuallyCorrected: { $ne: true },
        },
        { $set: { attendanceStatus } },
      );
    }
  }

  return day;
};

// Validate date format
const isValidDate = (date) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }

  const parsedDate = new Date(`${date}T00:00:00.000Z`);

  return (
    !isNaN(parsedDate.getTime()) && parsedDate.toISOString().startsWith(date)
  );
};

// Calculate working seconds
const calculateWorkingSeconds = (checkInTime, endTime) => {
  return Math.max(
    0,
    Math.floor(
      (new Date(endTime).getTime() - new Date(checkInTime).getTime()) / 1000,
    ),
  );
};

const getPermissionRequestsForDay = async (user_id, day) => {
  const { start, end } = getUtcDateBounds(day);
  return LeaveApply.find({
    user_id,
    leaveType: { $in: ["PERMISSION", "Permission"] },
    status: { $in: ["Pending", "Approved", "Rejected"] },
    fromDate: { $gte: start, $lt: end },
  })
    .select("fromTime toTime totalHours status")
    .lean();
};

const getMonthlyPermissionUsedHours = async (user_id, day) => {
  const { start, end } = getUtcMonthBounds(day);
  const approvedPermissions = await LeaveApply.find({
    user_id,
    status: "Approved",
    leaveType: { $in: ["PERMISSION", "Permission"] },
    fromDate: { $gte: start, $lt: end },
  })
    .select("totalHours")
    .lean();
  return approvedPermissions.reduce(
    (total, permission) => total + (Number(permission.totalHours) || 0),
    0,
  );
};

const refreshAttendanceStatus = async (user_id, day) => {
  const attendance = await Attendance.findOne({ user_id, day });
  if (!attendance || (!attendance.finalizedAt && !attendance.checkOutTime)) {
    return attendance;
  }

  const asOf = attendance.checkOutTime || new Date();
  const permissions = await getPermissionRequestsForDay(user_id, day);
  const permissionCredit = getPermissionCreditInfo(
    attendance,
    permissions,
    asOf,
  );
  const monthlyPermissionUsedHours = await getMonthlyPermissionUsedHours(
    user_id,
    day,
  );
  const update = {
    requestedPermissionHours: permissionCredit.requestedPermissionHours,
    approvedPermissionRequestedHours:
      permissionCredit.approvedPermissionRequestedHours,
    approvedPermissionHours: permissionCredit.approvedPermissionHours,
    totalCreditedWorkingSeconds:
      getTotalWorkingSeconds(attendance, asOf) +
      permissionCredit.approvedPermissionHours * 3600,
    permissionStatus: permissionCredit.permissionStatus,
    monthlyPermissionUsedHours,
    monthlyPermissionRemainingHours: Math.max(
      0,
      MONTHLY_PERMISSION_LIMIT_HOURS - monthlyPermissionUsedHours,
    ),
  };
  await Attendance.updateOne({ _id: attendance._id }, { $set: update });

  if (!attendance.attendanceStatusManuallyCorrected) {
    const attendanceStatus = getSuggestedAttendanceStatus(
      attendance,
      asOf,
      permissionCredit.approvedPermissionHours,
      permissionCredit.lateArrivalUncoveredMinutes,
    );
    await Attendance.updateOne(
      {
        _id: attendance._id,
        attendanceStatusManuallyCorrected: { $ne: true },
      },
      { $set: { attendanceStatus } },
    );
  }

  return Attendance.findById(attendance._id);
};

// CHECK IN
const checkIn = async (user_id) => {
  const employee = await Employee.findOne({
    user_id,
  });

  if (!employee) {
    const error = new Error("Employee not found");
    error.statusCode = 404;
    throw error;
  }

  if (employee.status === "Inactive") {
    const error = new Error("Employee account is inactive");
    error.statusCode = 400;
    throw error;
  }
  const day = getToday();
  const existingAttendance = await Attendance.findOne({
    user_id,
    day,
  });
  if (existingAttendance?.finalizedAt) {
    const error = new Error("Today's attendance has already been finalized");
    error.statusCode = 400;
    throw error;
  }

  const checkInTime = new Date();

  if (!existingAttendance) {
    const newAttendance = {
      day,
      user_id: employee.user_id,
      employeeId: employee.employeeId,
      email: employee.email,
      checkInTime,
      checkOutTime: null,
      totalWorkingSeconds: 0,
      sessions: [{ checkInTime }],
      finalizedAt: null,
    };

    return Attendance.create({
      ...newAttendance,
      attendanceStatus: "In Progress",
    });
  }

  if (!existingAttendance.checkInTime) {
    const attendance = await Attendance.findOneAndUpdate(
      {
        _id: existingAttendance._id,
        checkInTime: null,
      },
      {
        $set: {
          checkInTime,
          checkOutTime: null,
          totalWorkingSeconds: 0,
          attendanceStatus: "In Progress",
          finalizedAt: null,
          sessions: [{ checkInTime }],
        },
      },
      { returnDocument: "after" },
    );

    if (!attendance) {
      const error = new Error("Unable to create attendance check-in");
      error.statusCode = 409;
      throw error;
    }

    return {
      ...attendance.toObject(),
      activeCheckInTime: checkInTime,
    };
  }

  if (!existingAttendance.checkOutTime) {
    const error = new Error("Employee is already checked in");
    error.statusCode = 400;
    throw error;
  }

  const previousSessions = existingAttendance.sessions || [];
  const sessionsToAppend = previousSessions.length
    ? [{ checkInTime }]
    : [
        {
          checkInTime: existingAttendance.checkInTime,
          checkOutTime: existingAttendance.checkOutTime,
          totalWorkingSeconds: existingAttendance.totalWorkingSeconds,
        },
        { checkInTime },
      ];

  const attendance = await Attendance.findOneAndUpdate(
    {
      _id: existingAttendance._id,
      checkOutTime: { $ne: null },
    },
    {
      $set: {
        checkOutTime: null,
        attendanceStatus: "In Progress",
        finalizedAt: null,
      },
      $push: {
        sessions: { $each: sessionsToAppend },
      },
    },
    { returnDocument: "after" },
  );

  if (!attendance) {
    const error = new Error("Employee is already checked in");
    error.statusCode = 400;
    throw error;
  }

  const data = attendance.toObject ? attendance.toObject() : attendance;

  return {
    ...data,
    activeCheckInTime: checkInTime,
  };
};

// CHECK OUT
const checkOut = async (user_id) => {
  const day = getToday();

  const attendance = await Attendance.findOne({
    user_id,
    day,
  });

  if (!attendance) {
    const error = new Error("No check-in record found for today");
    error.statusCode = 400;
    throw error;
  }

  if (attendance.finalizedAt) {
    const error = new Error("Today's attendance has already been finalized");
    error.statusCode = 400;
    throw error;
  }

  if (attendance.checkOutTime) {
    const error = new Error("Employee is not currently checked in");
    error.statusCode = 400;
    throw error;
  }

  const checkOutTime = new Date();

  const sessions = attendance.sessions || [];
  const activeSessionIndex = sessions.findIndex(
    (session) => !session.checkOutTime,
  );
  const activeCheckInTime =
    activeSessionIndex >= 0
      ? sessions[activeSessionIndex].checkInTime
      : attendance.checkInTime;

  const totalWorkingSeconds = calculateWorkingSeconds(
    activeCheckInTime,
    checkOutTime,
  );
  const accumulatedWorkingSeconds =
    (attendance.totalWorkingSeconds || 0) + totalWorkingSeconds;

  const update = {
    checkOutTime,
    totalWorkingSeconds: accumulatedWorkingSeconds,
  };

  if (activeSessionIndex >= 0) {
    sessions[activeSessionIndex].checkOutTime = checkOutTime;
    sessions[activeSessionIndex].totalWorkingSeconds = totalWorkingSeconds;
    update.sessions = sessions;
  } else {
    update.sessions = [
      {
        checkInTime: attendance.checkInTime,
        checkOutTime,
        totalWorkingSeconds,
      },
    ];
  }

  const permissions = await getPermissionRequestsForDay(user_id, day);
  const permissionCredit = getPermissionCreditInfo(
    {
      ...attendance.toObject(),
      ...update,
    },
    permissions,
    checkOutTime,
  );
  update.attendanceStatus = getSuggestedAttendanceStatus(
    {
      ...attendance.toObject(),
      ...update,
    },
    checkOutTime,
    permissionCredit.approvedPermissionHours,
    permissionCredit.lateArrivalUncoveredMinutes,
  );
  update.requestedPermissionHours = permissionCredit.requestedPermissionHours;
  update.approvedPermissionRequestedHours =
    permissionCredit.approvedPermissionRequestedHours;
  update.approvedPermissionHours = permissionCredit.approvedPermissionHours;
  update.totalCreditedWorkingSeconds =
    accumulatedWorkingSeconds + permissionCredit.approvedPermissionHours * 3600;
  update.permissionStatus = permissionCredit.permissionStatus;
  update.monthlyPermissionUsedHours = await getMonthlyPermissionUsedHours(
    user_id,
    day,
  );
  update.monthlyPermissionRemainingHours = Math.max(
    0,
    MONTHLY_PERMISSION_LIMIT_HOURS - update.monthlyPermissionUsedHours,
  );

  const updatedAttendance = await Attendance.findOneAndUpdate(
    {
      _id: attendance._id,
      checkOutTime: null,
    },
    { $set: update },
    { returnDocument: "after" },
  );

  if (!updatedAttendance) {
    const error = new Error("Employee is not currently checked in");
    error.statusCode = 400;
    throw error;
  }

  return updatedAttendance;
};

// FORMAT ATTENDANCE
const formatAttendance = (attendance) => {
  if (!attendance) {
    return null;
  }

  const data = attendance.toObject ? attendance.toObject() : attendance;
  if (
    data.day === getToday() &&
    data.checkInTime &&
    !data.finalizedAt &&
    !data.checkOutTime &&
    !data.attendanceStatusManuallyCorrected
  ) {
    data.attendanceStatus = "In Progress";
  }

  if (!data.checkInTime) {
    data.currentWorkingSeconds = 0;
    data.isCheckedIn = false;
    data.isCheckedOut = false;
    return data;
  }

  const sessions = data.sessions || [];
  const activeSession = sessions.find((session) => !session.checkOutTime);
  const activeCheckInTime =
    activeSession?.checkInTime ||
    (!data.checkOutTime ? data.checkInTime : null);

  data.activeCheckInTime = activeCheckInTime;

  // Employee has checked in but not checked out
  if (!data.checkOutTime) {
    data.currentWorkingSeconds =
      data.day === getToday()
        ? (data.totalWorkingSeconds || 0) +
          calculateWorkingSeconds(
            activeCheckInTime || data.checkInTime,
            new Date(),
          )
        : data.totalWorkingSeconds || 0;

    data.isCheckedIn = true;
    data.isCheckedOut = false;
  } else {
    // Employee has checked out
    data.currentWorkingSeconds = data.totalWorkingSeconds || 0;

    data.isCheckedIn = true;
    data.isCheckedOut = true;
  }

  return data;
};

const formatAttendanceWithPermissions = async (attendances) => {
  const formatted = attendances.map((attendance) => {
    const storedAttendanceStatus = attendance.attendanceStatus;
    return { ...formatAttendance(attendance), storedAttendanceStatus };
  });
  if (formatted.length === 0) return formatted;

  const days = formatted.map((attendance) => attendance.day).sort();
  const userIds = [
    ...new Set(formatted.map((attendance) => attendance.user_id)),
  ];
  const { start } = getUtcMonthBounds(days[0]);
  const { end } = getUtcMonthBounds(days[days.length - 1]);
  const permissions = await LeaveApply.find({
    user_id: { $in: userIds },
    leaveType: { $in: ["PERMISSION", "Permission"] },
    fromDate: { $gte: start, $lt: end },
    status: { $in: ["Pending", "Approved", "Rejected"] },
  })
    .select("user_id fromDate fromTime toTime totalHours status")
    .lean();
  const employees = await Employee.find({ user_id: { $in: userIds } })
    .select("user_id name employeeId")
    .lean();
  const employeeByUser = new Map(
    employees.map((employee) => [employee.user_id, employee]),
  );

  const byUserAndDay = new Map();
  const monthlyUsage = new Map();
  for (const permission of permissions) {
    const permissionDay = new Date(permission.fromDate)
      .toISOString()
      .slice(0, 10);
    const permissionMonth = permissionDay.slice(0, 7);
    const key = `${permission.user_id}:${permissionDay}`;
    const dayPermissions = byUserAndDay.get(key) || [];
    dayPermissions.push(permission);
    byUserAndDay.set(key, dayPermissions);

    if (permission.status === "Approved") {
      const monthKey = `${permission.user_id}:${permissionMonth}`;
      monthlyUsage.set(
        monthKey,
        (monthlyUsage.get(monthKey) || 0) +
          (Number(permission.totalHours) || 0),
      );
    }
  }

  return formatted.map((attendance) => {
    const requests =
      byUserAndDay.get(`${attendance.user_id}:${attendance.day}`) || [];
    const asOf = attendance.checkOutTime || new Date();
    const permissionCredit = getPermissionCreditInfo(
      attendance,
      requests,
      asOf,
    );
    const actualWorkingSeconds = Number(attendance.currentWorkingSeconds) || 0;
    let attendanceStatus = attendance.attendanceStatus;
    if (
      attendance.checkOutTime &&
      !attendance.attendanceStatusManuallyCorrected &&
      !["Approved", "Rejected"].includes(attendance.approvalStatus)
    ) {
      attendanceStatus = getSuggestedAttendanceStatus(
        attendance,
        asOf,
        permissionCredit.approvedPermissionHours,
        permissionCredit.lateArrivalUncoveredMinutes,
      );
    }
    const monthlyPermissionUsedHours =
      monthlyUsage.get(`${attendance.user_id}:${attendance.day.slice(0, 7)}`) ||
      0;
    const employee = employeeByUser.get(attendance.user_id);

    return {
      ...attendance,
      attendanceStatus,
      // Persisted status used for optimistic concurrency during HR correction.
      storedAttendanceStatus: attendance.storedAttendanceStatus,
      employeeName: employee?.name || "",
      employeeId: employee?.employeeId || attendance.employeeId,
      actualWorkingSeconds,
      actualWorkingHours: actualWorkingSeconds / 3600,
      ...permissionCredit,
      totalCreditedWorkingSeconds:
        actualWorkingSeconds + permissionCredit.approvedPermissionHours * 3600,
      totalCreditedWorkingHours:
        actualWorkingSeconds / 3600 + permissionCredit.approvedPermissionHours,
      monthlyPermissionAllowanceHours: MONTHLY_PERMISSION_LIMIT_HOURS,
      monthlyPermissionUsedHours,
      monthlyPermissionRemainingHours: Math.max(
        0,
        MONTHLY_PERMISSION_LIMIT_HOURS - monthlyPermissionUsedHours,
      ),
    };
  });
};

// DAILY ATTENDANCE
//
// user_id = ""              → all users
// user_id = "USR000001"     → particular user
//
// date = "" / not provided  → today's date
// date = "2026-09-18"       → selected date
//
const getDailyAttendance = async (user_id, date) => {
  const selectedDate = date && date.trim() !== "" ? date.trim() : getToday();

  if (!isValidDate(selectedDate)) {
    const error = new Error("Invalid date. Use YYYY-MM-DD format");
    error.statusCode = 400;
    throw error;
  }

  const filter = {
    day: selectedDate,
  };

  if (user_id && user_id.trim() !== "") {
    filter.user_id = user_id.trim();
  }

  const attendance = await Attendance.find(filter).sort({
    employeeId: 1,
  });

  return formatAttendanceWithPermissions(attendance);
};

// ATTENDANCE HISTORY
//
// user_id = ""              → all users
// user_id = "USR000001"     → particular user
//
// date = "" / not provided  → all dates
// date = "2026-09-18"       → selected date
//
const getAttendanceHistory = async (user_id, date) => {
  const filter = {};

  if (user_id && user_id.trim() !== "") {
    filter.user_id = user_id.trim();
  }

  if (date && date.trim() !== "") {
    const selectedDate = date.trim();

    if (!isValidDate(selectedDate)) {
      const error = new Error("Invalid date. Use YYYY-MM-DD format");
      error.statusCode = 400;
      throw error;
    }

    filter.day = selectedDate;
  }

  const attendance = await Attendance.find(filter).sort({
    day: -1,
    employeeId: 1,
  });

  return formatAttendanceWithPermissions(attendance);
};

const getAttendanceExportRows = async (
  startDate,
  endDate,
  leaveType = "ALL",
  daysMode = "WEEKDAYS_MON_FRI",
) => {
  const DAY_MS = 86400000;
  const rangeStart = new Date(`${startDate}T00:00:00.000Z`);
  const rangeEnd = new Date(`${endDate}T00:00:00.000Z`);

  const leaveTypeAliases = {
    CL: ["CL", "Casual Leave"],
    SL: ["SL", "Sick Leave"],
    COMP_OFF: ["COMP_OFF"],
    PERMISSION: ["PERMISSION", "Permission"],
  };

  const selectedTypes =
    leaveType === "ALL"
      ? Object.values(leaveTypeAliases).flat()
      : leaveTypeAliases[leaveType];

  if (!selectedTypes) {
    const error = new Error("Invalid leave type filter");
    error.statusCode = 400;
    throw error;
  }

  if (!["WEEKDAYS_MON_FRI", "WEEKDAYS_MON_SAT"].includes(daysMode)) {
    const error = new Error("Invalid days mode");
    error.statusCode = 400;
    throw error;
  }

  // Company holidays supplied for the 2026 calendar.
  const fixedHolidays = new Set([
    "2026-01-01",
    "2026-01-15",
    "2026-01-16",
    "2026-01-17",
    "2026-01-26",
    "2026-03-19",
    "2026-03-21",
    "2026-04-14",
    "2026-05-01",
    "2026-05-28",
    "2026-06-26",
    "2026-08-15",
    "2026-08-26",
    "2026-10-02",
    "2026-10-19",
    "2026-10-20",
    "2026-11-08",
    "2026-12-25",
  ]);

  const [attendance, approvedLeaves, activeHolidays] = await Promise.all([
    Attendance.find({
      day: { $gte: startDate, $lte: endDate },
    })
      .sort({ day: 1, employeeId: 1 })
      .lean(),

    LeaveApply.find({
      status: "Approved",
      leaveType: {
        $in: Object.values(leaveTypeAliases).flat(),
      },
      $or: [
        {
          fromDate: { $lte: rangeEnd },
          toDate: { $gte: rangeStart },
        },
        {
          compOffDate: {
            $gte: rangeStart,
            $lte: rangeEnd,
          },
        },
      ],
    })
      .select("user_id leaveType fromDate toDate totalDays compOffDate")
      .lean(),

    Holiday.find({
      status: "Active",
      holidayDate: {
        $gte: startDate,
        $lte: endDate,
      },
    })
      .select("holidayDate holidayType")
      .lean(),
  ]);

  const holidayDates = new Set(fixedHolidays);
  const workingDayOverrides = new Set();

  for (const holiday of activeHolidays) {
    const date = String(holiday.holidayDate || "").slice(0, 10);
    if (!date) continue;

    const type = String(holiday.holidayType || "")
      .trim()
      .toLowerCase();

    if (type === "working day") {
      workingDayOverrides.add(date);
      holidayDates.delete(date);
    } else {
      holidayDates.add(date);
      workingDayOverrides.delete(date);
    }
  }

  // Generate the actual working dates for the selected range.
  const workingDates = [];

  for (
    let timestamp = rangeStart.getTime();
    timestamp <= rangeEnd.getTime();
    timestamp += DAY_MS
  ) {
    const date = new Date(timestamp);
    const day = date.getUTCDay();
    const key = date.toISOString().slice(0, 10);

    const isSpecialWorkingDay = workingDayOverrides.has(key);
    const isWeekday = day >= 1 && day <= 5;
    const isSaturday = day === 6;

    const isWorkingDay =
      isSpecialWorkingDay ||
      (isWeekday && !holidayDates.has(key)) ||
      (daysMode === "WEEKDAYS_MON_SAT" && isSaturday && isSpecialWorkingDay);

    if (isWorkingDay) {
      workingDates.push(key);
    }
  }

  const workingDateSet = new Set(workingDates);
  const totalWorkingDays = workingDates.length;

  const userIds = [
    ...new Set([
      ...attendance.map((record) => record.user_id),
      ...approvedLeaves.map((leave) => leave.user_id),
    ]),
  ].filter(Boolean);

  const employees = await Employee.find({
    user_id: { $in: userIds },
  })
    .select("user_id name employeeId")
    .lean();

  const employeeByUser = new Map(
    employees.map((employee) => [employee.user_id, employee]),
  );

  const summaries = new Map();

  const getSummary = (userId, employeeId = "") => {
    if (!summaries.has(userId)) {
      const employee = employeeByUser.get(userId);

      summaries.set(userId, {
        employeeId: employee?.employeeId || employeeId || "",
        employeeName: employee?.name || "",
        totalWorkingDays,
        totalDays: totalWorkingDays,
        present: 0,
        cl: 0,
        sl: 0,
        compOff: 0,
        lop: 0,
      });
    }

    return summaries.get(userId);
  };

  // Store approved full-day leave dates to prevent duplicate LOP.
  const approvedLeaveDatesByUser = new Map();

  const addApprovedLeaveDate = (userId, date) => {
    if (!workingDateSet.has(date)) return;

    const dates = approvedLeaveDatesByUser.get(userId) || new Set();

    dates.add(date);
    approvedLeaveDatesByUser.set(userId, dates);
  };

  // Process approved leaves.
  for (const leave of approvedLeaves) {
    if (!leave.user_id) continue;

    const rawType = String(leave.leaveType || "")
      .trim()
      .toUpperCase();

    let targetColumn = null;

    if (["CL", "CASUAL LEAVE"].includes(rawType)) {
      targetColumn = "cl";
    } else if (["SL", "SICK LEAVE"].includes(rawType)) {
      targetColumn = "sl";
    } else if (rawType === "COMP_OFF") {
      targetColumn = "compOff";
    }

    // Permission is not a full-day leave.
    if (!targetColumn) continue;

    const isCompOff = targetColumn === "compOff";

    const leaveStart =
      isCompOff && leave.compOffDate
        ? new Date(leave.compOffDate)
        : new Date(leave.fromDate);

    const leaveEnd =
      isCompOff && leave.compOffDate
        ? new Date(leave.compOffDate)
        : new Date(leave.toDate || leave.fromDate);

    if (
      Number.isNaN(leaveStart.getTime()) ||
      Number.isNaN(leaveEnd.getTime())
    ) {
      continue;
    }

    const leaveStartKey = leaveStart.toISOString().slice(0, 10);
    const leaveEndKey = leaveEnd.toISOString().slice(0, 10);

    const leaveWorkingDates = [];

    for (
      let timestamp = Date.parse(`${leaveStartKey}T00:00:00.000Z`);
      timestamp <= Date.parse(`${leaveEndKey}T00:00:00.000Z`);
      timestamp += DAY_MS
    ) {
      const key = new Date(timestamp).toISOString().slice(0, 10);

      if (workingDateSet.has(key)) {
        leaveWorkingDates.push(key);
      }
    }

    // Approved leave dates override Absent for LOP purposes.
    for (const date of leaveWorkingDates) {
      addApprovedLeaveDate(leave.user_id, date);
    }

    // Respect the selected leave-type filter for displayed leave totals.
    if (!selectedTypes.includes(leave.leaveType)) continue;

    const summary = getSummary(leave.user_id);

    const overlappingDates = leaveWorkingDates.filter(
      (date) => date >= startDate && date <= endDate,
    );

    if (overlappingDates.length === 0) continue;

    const requestedDays =
      Number(leave.totalDays) > 0
        ? Number(leave.totalDays)
        : leaveWorkingDates.length;

    const dailyLeaveValue =
      leaveWorkingDates.length > 0
        ? requestedDays / leaveWorkingDates.length
        : 0;

    summary[targetColumn] += overlappingDates.length * dailyLeaveValue;
  }

  // Process attendance records.
  for (const record of attendance) {
    if (!record.user_id || !workingDateSet.has(record.day)) {
      continue;
    }

    const summary = getSummary(record.user_id, record.employeeId);

    const status = String(record.attendanceStatus || "")
      .trim()
      .toLowerCase();

    const approvedLeaveDates = approvedLeaveDatesByUser.get(record.user_id);

    // Approved leave must not also count as Absent / LOP.
    if (approvedLeaveDates?.has(record.day)) {
      continue;
    }

    if (["present", "late present", "present late"].includes(status)) {
      summary.present += 1;
    } else if (status === "half-day present") {
      summary.present += 0.5;
    } else if (status === "absent") {
      summary.lop += 1;
    }
  }

  return [...summaries.values()]
    .map((summary) => ({
      ...summary,
      totalWorkingDays,
      totalDays: totalWorkingDays,
      totalLeaveDays: summary.cl + summary.sl + summary.compOff,
    }))
    .sort((a, b) => String(a.employeeId).localeCompare(String(b.employeeId)));
};

const getAttendanceApprovals = async () => {
  return Attendance.find({
    approvalStatus: "Pending",
    finalizedAt: { $ne: null },
    day: { $lt: getToday() },
  })
    .sort({ day: -1, employeeId: 1 })
    .lean();
};

const reviewAttendance = async (attendanceId, decision, reviewerId) => {
  if (!["Approved", "Rejected"].includes(decision)) {
    const error = new Error("Decision must be Approved or Rejected");
    error.statusCode = 400;
    throw error;
  }

  const attendance = await Attendance.findOne({
    _id: attendanceId,
    approvalStatus: "Pending",
    finalizedAt: { $ne: null },
    day: { $lt: getToday() },
  });

  if (!attendance) {
    const error = new Error(
      "Pending attendance was not found or has already been reviewed",
    );
    error.statusCode = 404;
    throw error;
  }

  const nextStatus =
    decision === "Approved" &&
    ["Late Present", "Present Late"].includes(attendance.attendanceStatus)
      ? "Present"
      : attendance.attendanceStatus;

  attendance.approvalStatus = decision;
  attendance.reviewedBy = reviewerId;
  attendance.reviewedAt = new Date();
  attendance.attendanceStatus = nextStatus;

  await attendance.save();

  return attendance;
};

// PARTICULAR EMPLOYEE ATTENDANCE
// Used for Admin / HR employee view
//
// user_id is received through payload
//
const getEmployeeAttendance = async (user_id, date) => {
  if (!user_id || user_id.trim() === "") {
    const error = new Error("User ID is required");
    error.statusCode = 400;
    throw error;
  }

  return getAttendanceHistory(user_id.trim(), date);
};

const correctAttendanceStatus = async (
  user_id,
  day,
  currentStatus,
  newStatus,
  reason,
  hrUserId,
) => {
  const cleanUserId = typeof user_id === "string" ? user_id.trim() : "";
  const cleanDay = typeof day === "string" ? day.trim() : "";
  const cleanReason = typeof reason === "string" ? reason.trim() : "";

  if (!cleanUserId || !cleanDay || !hrUserId) {
    const error = new Error("Employee ID, date, and HR user ID are required");
    error.statusCode = 400;
    throw error;
  }

  if (!isValidDate(cleanDay)) {
    const error = new Error("Invalid date. Use YYYY-MM-DD format");
    error.statusCode = 400;
    throw error;
  }

  const normalize = (value) => {
    const key = String(value ?? "")
      .trim()
      .toLowerCase();
    return (
      {
        present: "Present",
        absent: "Absent",
        pending: "Pending",
        "half-day present": "Half-Day Present",
        "late present": "Late Present",
        "present late": "Late Present",
        "early departure": "Early Departure",
        "in progress": "In Progress",
      }[key] || key
    );
  };
  const allowedCorrections = {
    Absent: ["Present"],
    Present: ["Absent"],
    "Half-Day Present": ["Present"],
    Pending: ["Present", "Absent"],
    "Late Present": ["Present"],
    "Early Departure": ["Present"],
    "In Progress": ["Present", "Absent"],
  };
  const expected = normalize(currentStatus);
  const target = normalize(newStatus);
  if (expected === "In Progress" && cleanDay >= getToday()) {
    const error = new Error(
      "In-progress attendance can only be corrected for a past date",
    );
    error.statusCode = 400;
    throw error;
  }
  if (
    !allowedCorrections[expected] ||
    (expected !== target && !allowedCorrections[expected].includes(target))
  ) {
    const error = new Error("Invalid attendance status correction");
    error.statusCode = 400;
    throw error;
  }
  const existing = await Attendance.findOne({
    user_id: cleanUserId,
    day: cleanDay,
  }).lean();
  if (!existing) {
    const error = new Error(
      "Attendance record was not found for this employee and date",
    );
    error.statusCode = 404;
    throw error;
  }
  const stored = existing.attendanceStatus;
  const [formatted] = await formatAttendanceWithPermissions([
    { ...existing, attendanceStatus: stored ?? "Pending" },
  ]);
  if (
    expected !== normalize(stored ?? "Pending") &&
    expected !== normalize(formatted.attendanceStatus)
  ) {
    const error = new Error(
      "Attendance status has changed. Refresh and try again.",
    );
    error.statusCode = 409;
    throw error;
  }
  if (expected === target && normalize(stored) === target) return existing;
  if (!cleanReason || cleanReason.length > 1000) {
    const error = new Error(
      "A correction reason of 1 to 1000 characters is required",
    );
    error.statusCode = 400;
    throw error;
  }
  const attendance = await Attendance.findOneAndUpdate(
    {
      _id: existing._id,
      attendanceStatus: stored === undefined ? { $exists: false } : stored,
      updatedAt:
        existing.updatedAt === undefined
          ? { $exists: false }
          : existing.updatedAt,
    },
    {
      $set: {
        attendanceStatus: target,
        attendanceStatusManuallyCorrected: true,
      },
      $push: {
        attendanceCorrections: {
          hrUserId,
          previousStatus: stored ?? "Pending",
          newStatus: target,
          reason: cleanReason,
          modifiedAt: new Date(),
        },
      },
    },
    { new: true, runValidators: true },
  );
  if (attendance) return attendance;
  const error = new Error(
    "Attendance changed during correction. Refresh and try again.",
  );
  error.statusCode = 409;
  throw error;
};

const getMyAttendanceStatus = async (user_id) => {
  const selectedDate = getToday();

  const attendance = await Attendance.findOne({
    user_id,
    day: selectedDate,
  })
    .select(
      "user_id employeeId email day checkInTime checkOutTime totalWorkingSeconds sessions attendanceStatus",
    )
    .lean();

  return attendance;
};

module.exports = {
  checkIn,
  checkOut,
  getDailyAttendance,
  getAttendanceHistory,
  getAttendanceExportRows,
  getEmployeeAttendance,
  getAttendanceApprovals,
  reviewAttendance,
  correctAttendanceStatus,
  refreshAttendanceStatus,
  finalizeAttendanceForDay,
  getSuggestedAttendanceStatus,
  getPermissionCreditInfo,
  hasDailyFinalizationWindowOpened,
  getMyAttendanceStatus,
};
