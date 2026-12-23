export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { validateServerConfig } = await import("@/lib/config");
    const { validateKnowledgeConfig } = await import("@/lib/documents/config");
    const config = validateServerConfig();
    const knowledge = validateKnowledgeConfig();
    console.info(
      `[Sanctiva Startup] Configuration validated: provider=${config.inferenceProvider}, authMode=${config.auth.mode}, endpoint=${config.llamaCppBaseUrl}, models=${config.modelsRegistry.models.length}, qdrant=${knowledge.qdrantBaseUrl}/${knowledge.qdrantCollectionName}, embeddings=${knowledge.embeddingBaseUrl}`
    );
  }
}
