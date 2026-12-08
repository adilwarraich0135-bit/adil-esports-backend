
import admin from "firebase-admin";

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(
    process.env.FIREBASE_SERVICE_ACCOUNT
  );

  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
}

const db = admin.firestore();

export const handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };

  const send = (statusCode, data) => ({
    statusCode,
    headers,
    body: JSON.stringify(data)
  });

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return send(405, { error: "POST method required" });
  }

  try {
    const auth =
      event.headers.authorization ||
      event.headers.Authorization ||
      "";

    if (!auth.startsWith("Bearer ")) {
      return send(401, { error: "Please login first" });
    }

    const decoded = await admin.auth().verifyIdToken(
      auth.substring(7)
    );

    const data = JSON.parse(event.body || "{}");
    const tournamentId = String(data.tournamentId || "").trim();

    if (!tournamentId || tournamentId.includes("/")) {
      return send(400, { error: "Invalid tournament ID" });
    }

    const uid = decoded.uid;

    const userRef = db.collection("users").doc(uid);
    const tournamentRef = db.collection("tournaments").doc(tournamentId);

    const safeId = Buffer.from(tournamentId).toString("base64url");

    const joinRef = db.collection("joinRequests")
      .doc(uid + "_" + safeId);

    const result = await db.runTransaction(async (tx) => {
      const joinDoc = await tx.get(joinRef);
      const userDoc = await tx.get(userRef);
      const tournamentDoc = await tx.get(tournamentRef);

      if (joinDoc.exists) throw new Error("ALREADY_JOINED");
      if (!userDoc.exists) throw new Error("USER_NOT_FOUND");
      if (!tournamentDoc.exists) throw new Error("TOURNAMENT_NOT_FOUND");

      const user = userDoc.data();
      const tournament = tournamentDoc.data();

      const status = String(
        tournament.status || tournament.Status || "Open"
      ).toLowerCase();

      if (status !== "open") {
        throw new Error("TOURNAMENT_CLOSED");
      }

      const fee = Number(
        tournament.entryFee ??
        tournament.fee ??
        tournament.entry_fee ??
        0
      );

      if (!Number.isFinite(fee) || fee < 0) {
        throw new Error("INVALID_FEE");
      }

      const balanceField =
        user.balance !== undefined ? "balance" : "coins";

      const balance = Number(user[balanceField] || 0);

      if (!Number.isFinite(balance) || balance < fee) {
        throw new Error("INSUFFICIENT_COINS");
      }

      const newBalance = balance - fee;

      tx.update(userRef, {
        [balanceField]: newBalance
      });

      tx.set(joinRef, {
        playerUid: uid,
        playerName: user.displayName || decoded.name || "Player",
        playerEmail: user.email || decoded.email || "",
        tournamentId: tournamentId,
        tournamentTitle: tournament.title || "Tournament",
        entryFee: fee,
        status: "Joined",
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        balance: newBalance,
        fee: fee
      };
    });

    return send(200, {
      success: true,
      message: "Tournament joined successfully",
      deductedCoins: result.fee,
      balance: result.balance
    });

  } catch (error) {
    const messages = {
      ALREADY_JOINED: "You have already joined this tournament",
      USER_NOT_FOUND: "Player account not found",
      TOURNAMENT_NOT_FOUND: "Tournament not found",
      TOURNAMENT_CLOSED: "Tournament is closed",
      INVALID_FEE: "Invalid entry fee",
      INSUFFICIENT_COINS: "You do not have enough coins"
    };

    if (messages[error.message]) {
      return send(400, { error: messages[error.message] });
    }

    console.error(error);
    return send(500, {
      error: "Server error. Please try again."
    });
  }
};

