CREATE TABLE "ProjectCreation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "key" VARCHAR(36) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProjectCreation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProjectCreation_projectId_key" ON "ProjectCreation"("projectId");
CREATE UNIQUE INDEX "ProjectCreation_userId_workspaceId_key_key" ON "ProjectCreation"("userId", "workspaceId", "key");
CREATE INDEX "ProjectCreation_workspaceId_idx" ON "ProjectCreation"("workspaceId");
ALTER TABLE "ProjectCreation" ADD CONSTRAINT "ProjectCreation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectCreation" ADD CONSTRAINT "ProjectCreation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectCreation" ADD CONSTRAINT "ProjectCreation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
