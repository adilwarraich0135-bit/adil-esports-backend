
import {
  db,
  auth,
  ADMIN_UID,
  FieldValue
} from "./_shared/wallet-data.js";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

export const handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  const reply = (statusCode, data) => ({
    statusCode,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });

  if (event.httpMethod !== "POST") {
    return reply(405, { success: false, message: "POST only" });
  }

  try {
    const token = (event.headers.authorization || "").replace("Bearer ", "");
    if (!token) {
      return reply(401, { success: false, message: "Login required" });
    }

    const decoded = await auth.verifyIdToken(token);
    const uid = decoded.uid;
    const data = JSON.parse(event.body || "{}");
    const action = data.action;

    // PLAYER: Submit withdrawal request
    if (action === "withdraw") {
      const amount = Number(data.amount);
      const method = String(data.method || "").trim();
      const accountName = String(data.accountName || "").trim();
      const accountNumber = String(data.accountNumber || "").trim();

      const allowedMethods = [
        "JazzCash",
        "Easypaisa",
        "UPay",
        "Nayapay",
        "SadaPay"
      ];

      if (!Number.isFinite(amount) || amount <= 0) {
        return reply(400, { success: false, message: "Invalid amount" });
      }

      if (!allowedMethods.includes(method) || !accountName || !accountNumber) {
        return reply(400, { success: false, message: "Invalid withdrawal details" });
      }

      const userRef = db.collection("users").doc(uid);
      const requestRef = db.collection("walletRequests").doc();

      await db.runTransaction(async (tx) => {
        const userSnap = await tx.get(userRef);

        if (!userSnap.exists) throw new Error("USER_NOT_FOUND");

        const user = userSnap.data();
        const balance = Number(user.balance || 0);

        if (balance < amount) throw new Error("INSUFFICIENT_BALANCE");

        // Deduct immediately when request is submitted
        tx.update(userRef, {
          balance: balance - amount
        });

        tx.set(requestRef, {
          uid,
          playerUid: uid,
          playerName: user.name || user.playerName || "",
          playerEmail: decoded.email || "",
          type: "Withdrawal",
          amount,
          method,
          accountName,
          accountNumber,
          status: "Pending",
          balanceDeducted: true,
          refunded: false,
          createdAt: FieldValue.serverTimestamp()
        });
      });

      return reply(200, {
        success: true,
        message: "Withdrawal request submitted",
        requestId: requestRef.id
      });
    }

    // ADMIN: Approve or reject withdrawal
    if (action === "approve" || action === "reject") {
      if (uid !== ADMIN_UID) {
        return reply(403, { success: false, message: "Admin only" });
      }

      const requestId = String(data.requestId || "");
      if (!requestId) {
        return reply(400, { success: false, message: "Request ID required" });
      }

      const requestRef = db.collection("walletRequests").doc(requestId);

      await db.runTransaction(async (tx) => {
        const requestSnap = await tx.get(requestRef);

        if (!requestSnap.exists) throw new Error("REQUEST_NOT_FOUND");

        const request = requestSnap.data();

        if (request.type !== "Withdrawal") {
          throw new Error("NOT_WITHDRAWAL");
        }

        if (request.status !== "Pending") {
          throw new Error("ALREADY_PROCESSED");
        }

        if (action === "approve") {
          // Money was already deducted on submission.
          tx.update(requestRef, {
            status: "Approved",
            processedAt: FieldValue.serverTimestamp()
          });
        } else {
          // Refund exactly once on rejection.
          if (request.refunded === true) {
            throw new Error("ALREADY_REFUNDED");
          }

          const userRef = db.collection("users").doc(
            request.playerUid || request.uid
          );

          const userSnap = await tx.get(userRef);
          if (!userSnap.exists) throw new Error("USER_NOT_FOUND");

          const user = userSnap.data();
          const balance = Number(user.balance || 0);
          const amount = Number(request.amount || 0);

          if (!Number.isFinite(amount) || amount <= 0) {
            throw new Error("INVALID_AMOUNT");
          }

          tx.update(userRef, {
            balance: balance + amount
          });

          tx.update(requestRef, {
            status: "Rejected",
            refunded: true,
            refundedAt: FieldValue.serverTimestamp(),
            processedAt: FieldValue.serverTimestamp()
          });
        }
      });

      return reply(200, {
        success: true,
        message: action === "approve"
          ? "Withdrawal approved"
          : "Withdrawal rejected and refunded"
      });
    }

    return reply(400, { success: false, message: "Invalid action" });

  } catch (error) {
    const messages = {
      USER_NOT_FOUND: "User not found",
      INSUFFICIENT_BALANCE: "Insufficient wallet balance",
      REQUEST_NOT_FOUND: "Request not found",
      NOT_WITHDRAWAL: "This is not a withdrawal request",
      ALREADY_PROCESSED: "Request already processed",
      ALREADY_REFUNDED: "Amount already refunded",
      INVALID_AMOUNT: "Invalid request amount"
    };

    const message = messages[error.message] || error.message || "Server error";
    const status = error.message === "INSUFFICIENT_BALANCE" ? 400 : 500;

    return reply(status, { success: false, message });
  }
};
wallet.js
