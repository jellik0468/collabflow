CREATE TABLE "WorkspaceCreation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" VARCHAR(36) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "workspaceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkspaceCreation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkspaceCreation_workspaceId_key" ON "WorkspaceCreation"("workspaceId");
CREATE UNIQUE INDEX "WorkspaceCreation_userId_key_key" ON "WorkspaceCreation"("userId", "key");
ALTER TABLE "WorkspaceCreation" ADD CONSTRAINT "WorkspaceCreation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkspaceCreation" ADD CONSTRAINT "WorkspaceCreation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
