/** Админская База знаний (/kb/admin): контент показывается только администратору. */
import React from 'react';
import Head from 'expo-router/head';
import { KnowledgeBaseScreen } from '../../src/components/kb/KnowledgeBaseScreen';

export default function KnowledgeBaseAdminRoute() {
  return (
    <>
      <Head>
        <title>База знаний Kinto — администраторам</title>
        <meta name="robots" content="noindex" />
      </Head>
      <KnowledgeBaseScreen space="admin" />
    </>
  );
}
