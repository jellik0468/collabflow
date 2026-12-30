CREATE TABLE "TaskCreation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "key" VARCHAR(36) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "taskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskCreation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TaskCreation_taskId_key" ON "TaskCreation"("taskId");
CREATE UNIQUE INDEX "TaskCreation_userId_projectId_key_key" ON "TaskCreation"("userId", "projectId", "key");
CREATE INDEX "TaskCreation_projectId_idx" ON "TaskCreation"("projectId");
ALTER TABLE "TaskCreation" ADD CONSTRAINT "TaskCreation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskCreation" ADD CONSTRAINT "TaskCreation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskCreation" ADD CONSTRAINT "TaskCreation_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;
